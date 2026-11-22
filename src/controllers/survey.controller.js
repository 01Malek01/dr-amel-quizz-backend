const { ApiError } = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { escapeRegex } = require('../utils/escapeRegex');
const Survey = require('../models/Survey');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyResponse = require('../models/SurveyResponse');
const Exam = require('../models/Exam');
const User = require('../models/User');
const {
  normalizeScaleInput,
  getPostExamSurvey,
  savePostExamSurvey,
  resetPostExamSurvey,
  getPreExamSurvey,
  savePreExamSurvey,
  resetPreExamSurvey,
} = require('../services/scaleDefinition.service');
const {
  applyScaleToAllSurveys,
  ensureCode,
  questionCountFor,
  saveQuestions,
} = require('../services/survey.service');

const listSurveys = asyncHandler(async (req, res) => {
  const { search = '', status = '' } = req.query;

  const filter = {};
  if (search.trim()) filter.title = { $regex: escapeRegex(search.trim()), $options: 'i' };

  const surveys = await Survey.find(filter)
    .populate('exam', 'title')
    .sort({ createdAt: -1 });

  const data = await Promise.all(
    surveys.map(async (survey) => {
      const questionCount = await questionCountFor(survey._id);
      const responseCount = await SurveyResponse.countDocuments({ survey: survey._id });
      return {
        ...survey.toObject(),
        questionCount,
        responseCount,
        examTitle: survey.exam?.title || 'محذوف',
        link: survey.code ? `/survey/${survey.code}` : null,
      };
    })
  );

  const filtered =
    status === 'active' ? data.filter((s) => s.isActive)
    : status === 'inactive' ? data.filter((s) => !s.isActive)
    : data;

  res.json({ success: true, data: filtered });
});

const getSurvey = asyncHandler(async (req, res) => {
  const survey = await Survey.findById(req.params.id).populate('exam', 'title');
  if (!survey) throw new ApiError(404, 'المقياس غير موجود');

  const questions = await SurveyQuestion.find({ survey: survey._id }).sort({ order: 1 });
  const responseCount = await SurveyResponse.countDocuments({ survey: survey._id });

  res.json({
    success: true,
    data: {
      ...survey.toObject(),
      examTitle: survey.exam?.title || 'محذوف',
      questionCount: questions.length,
      responseCount,
      link: survey.code ? `/survey/${survey.code}` : null,
      questions,
    },
  });
});

// رابط المقياس القبلي يبدأ بنسخة من المقياس البعدي الحالي، ثم يعدّل المسؤول عنوانه
// وتعليماته وعباراته لكل رابط على حدة. الاختيارات ودرجاتها ثابتة.
const assertExamHasNoSurvey = async (examId, excludeSurveyId = null) => {
  const query = { exam: examId };
  if (excludeSurveyId) query._id = { $ne: excludeSurveyId };
  const existing = await Survey.findOne(query).select('_id');
  if (existing) {
    // رابط مقياس واحد لكل اختبار، حتى تُجمع نتائج طلاب الاختبار في مكان واحد.
    throw new ApiError(409, 'يوجد رابط مقياس لهذا الاختبار بالفعل — افتحه من قائمة المقاييس');
  }
};

const getTemplate = asyncHandler(async (req, res) => {
  const { title, intro, choices, items } = await getPreExamSurvey();
  res.json({ success: true, data: { title, intro, choices, items } });
});

const createSurvey = asyncHandler(async (req, res) => {
  const { exam } = req.body;
  if (!exam) throw new ApiError(400, 'اختر الاختبار المرتبط بهذا المقياس');

  const examDoc = await Exam.findById(exam);
  if (!examDoc) throw new ApiError(404, 'الاختبار غير موجود');

  await assertExamHasNoSurvey(examDoc._id);

  const template = await getPreExamSurvey();
  let survey = await Survey.create({
    title: template.title,
    intro: template.intro,
    exam: examDoc._id,
    choices: template.choices.map((c) => ({ label: c.label, score: c.score })),
    isPredefined: true,
    isActive: true,
    createdBy: req.user._id,
  });

  survey = await ensureCode(survey);
  await survey.save();

  await saveQuestions(survey._id, template.items.map((text) => ({ _id: null, text })));

  const questionCount = await questionCountFor(survey._id);
  res.status(201).json({
    success: true,
    data: {
      ...survey.toObject(),
      questionCount,
      examTitle: examDoc.title,
      link: `/survey/${survey.code}`,
    },
  });
});

/*
 * تعديل رابط المقياس: الاختبار المرتبط، و/أو العنوان والتعليمات والعبارات.
 * كل حقل اختياري. يُتحقق من كل شيء قبل أي حفظ.
 */
const updateSurvey = asyncHandler(async (req, res) => {
  let survey = await Survey.findById(req.params.id);
  if (!survey) throw new ApiError(404, 'المقياس غير موجود');

  const { exam, title, intro, items } = req.body;
  if (exam === undefined && items === undefined && title === undefined && intro === undefined) {
    throw new ApiError(400, 'لا يوجد ما يُحفظ');
  }

  let examDoc = null;
  if (exam !== undefined) {
    if (!exam) throw new ApiError(400, 'اختر الاختبار المرتبط بهذا المقياس');
    examDoc = await Exam.findById(exam);
    if (!examDoc) throw new ApiError(404, 'الاختبار غير موجود');
    await assertExamHasNoSurvey(examDoc._id, survey._id);
  }

  let content = null;
  if (items !== undefined || title !== undefined || intro !== undefined) {
    const current = await SurveyQuestion.find({ survey: survey._id }).sort({ order: 1 });
    content = normalizeScaleInput({
      title: title !== undefined ? title : survey.title,
      intro: intro !== undefined ? intro : survey.intro,
      items: items !== undefined ? items : current.map((q) => ({ _id: q._id, text: q.text })),
    });
  }

  if (examDoc) survey.exam = examDoc._id;
  if (content) {
    survey.title = content.title;
    survey.intro = content.intro;
    if (items !== undefined) await saveQuestions(survey._id, content.items);
  }
  survey = await ensureCode(survey);
  await survey.save();

  const populated = await Survey.findById(survey._id).populate('exam', 'title');
  const questions = await SurveyQuestion.find({ survey: survey._id }).sort({ order: 1 });
  res.json({
    success: true,
    data: {
      ...populated.toObject(),
      examTitle: populated.exam?.title || 'محذوف',
      questionCount: questions.length,
      questions,
    },
  });
});

// المقياس البعدي (بعد كل اختبار تغذية راجعة): يعدّله المسؤول لكل الاختبارات
const getPostExamScale = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await getPostExamSurvey() });
});

const updatePostExamScale = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await savePostExamSurvey(req.body || {}) });
});

const resetPostExamScale = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await resetPostExamSurvey() });
});

// المقياس القبلي: نسخة واحدة يعدّلها المسؤول فتسري على كل روابط المقاييس القبلية
const preScalePayload = async (data) => ({ ...data, linkCount: await Survey.countDocuments() });

const getPreExamScale = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await preScalePayload(await getPreExamSurvey()) });
});

const updatePreExamScale = asyncHandler(async (req, res) => {
  const saved = await savePreExamSurvey(req.body || {});
  const appliedTo = await applyScaleToAllSurveys(saved);
  res.json({ success: true, data: { ...(await preScalePayload(saved)), appliedTo } });
});

const resetPreExamScale = asyncHandler(async (req, res) => {
  const saved = await resetPreExamSurvey();
  const appliedTo = await applyScaleToAllSurveys(saved);
  res.json({ success: true, data: { ...(await preScalePayload(saved)), appliedTo } });
});

const setActive = asyncHandler(async (req, res) => {
  const survey = await Survey.findById(req.params.id);
  if (!survey) throw new ApiError(404, 'المقياس غير موجود');

  const { active } = req.body;
  survey.isActive = !!active;
  await survey.save();

  res.json({ success: true, data: survey });
});

const deleteSurvey = asyncHandler(async (req, res) => {
  const survey = await Survey.findById(req.params.id);
  if (!survey) throw new ApiError(404, 'المقياس غير موجود');

  await SurveyResponse.deleteMany({ survey: survey._id });
  await SurveyQuestion.deleteMany({ survey: survey._id });
  await survey.deleteOne();

  res.json({ success: true, message: 'تم حذف المقياس ونتائجه' });
});

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const getResults = asyncHandler(async (req, res) => {
  const survey = await Survey.findById(req.params.id).populate('exam', 'title');
  if (!survey) throw new ApiError(404, 'المقياس غير موجود');

  // نتائج المقياس المُشارَك عبر الرابط.
  const { student = '', group = '', source = 'standalone' } = req.query;

  const match = { survey: survey._id };

  // The student box is a free-text search (name or username); an id also works.
  let userIds = null;
  if (group) {
    const members = await User.find({ group }).select('_id');
    userIds = members.map((m) => String(m._id));
  }
  if (String(student).trim()) {
    const term = String(student).trim();
    let matched;
    if (/^[0-9a-fA-F]{24}$/.test(term)) {
      matched = [term];
    } else {
      const regex = { $regex: escapeRegex(term), $options: 'i' };
      const found = await User.find({ $or: [{ name: regex }, { username: regex }] }).select('_id');
      matched = found.map((m) => String(m._id));
    }
    userIds = userIds ? userIds.filter((id) => matched.includes(id)) : matched;
  }
  if (userIds) match.user = { $in: userIds };

  const sourceScope =
    source === 'in-test' || source === 'standalone' || source === 'all' ? source : 'standalone';
  if (sourceScope !== 'all') match.source = sourceScope;

  const responses = await SurveyResponse.find(match)
    .populate('user', 'name username group')
    .sort({ submittedAt: -1 });

  const data = responses.map((r) => ({
    _id: r._id,
    userId: r.user?._id,
    studentName: r.user?.name || 'محذوف',
    username: r.user?.username || '',
    totalScore: r.totalScore,
    questionCount: r.questionCount,
    result: r.result,
    source: r.source || 'standalone',
    questionOrder: r.questionOrder ?? null,
    session: r.session ?? null,
    submittedAt: r.submittedAt,
  }));

  // النتيجة النهائية = مجموع الدرجات ÷ عدد البنود المُجاب عنها
  const sumOf = (rows, key) => rows.reduce((acc, row) => acc + (Number(row[key]) || 0), 0);

  const filteredTotalScore = sumOf(data, 'totalScore');
  const filteredItemCount = sumOf(data, 'questionCount');

  // ملخص لكل طالب: يجمع كل تسليماته (خصوصًا مقاييس «داخل الاختبار» المتكررة)
  const perStudent = new Map();
  for (const row of data) {
    const key = String(row.userId || row.studentName);
    const entry = perStudent.get(key) || {
      key,
      userId: row.userId,
      studentName: row.studentName,
      username: row.username,
      responseCount: 0,
      totalScore: 0,
      itemCount: 0,
      lastSubmittedAt: row.submittedAt,
    };
    entry.responseCount += 1;
    entry.totalScore += Number(row.totalScore) || 0;
    entry.itemCount += Number(row.questionCount) || 0;
    if (new Date(row.submittedAt) > new Date(entry.lastSubmittedAt)) {
      entry.lastSubmittedAt = row.submittedAt;
    }
    perStudent.set(key, entry);
  }

  const byStudent = [...perStudent.values()]
    .map((entry) => ({
      ...entry,
      result: entry.itemCount ? round2(entry.totalScore / entry.itemCount) : 0,
    }))
    .sort((a, b) => b.result - a.result);

  const overallMatch = { survey: survey._id };
  if (sourceScope !== 'all') overallMatch.source = sourceScope;
  const allResponses = await SurveyResponse.find(overallMatch);
  const avgResult = allResponses.length
    ? allResponses.reduce((sum, r) => sum + (r.result || 0), 0) / allResponses.length
    : 0;

  const scores = (survey.choices || []).map((c) => Number(c.score) || 0);
  const itemCount = await questionCountFor(survey._id);

  res.json({
    success: true,
    data: {
      survey: {
        ...survey.toObject(),
        examTitle: survey.exam?.title || 'محذوف',
        questionCount: itemCount,
        responseCount: allResponses.length,
      },
      results: data,
      byStudent,
      source: sourceScope,
      // مفاتيح مختصرة تستخدمها الواجهة مباشرة
      responseCount: allResponses.length,
      avgResult: round2(avgResult),
      scale: {
        min: scores.length ? Math.min(...scores) : 1,
        max: scores.length ? Math.max(...scores) : 5,
        itemCount,
      },
      summary: {
        responseCount: data.length,
        studentCount: byStudent.length,
        totalScore: filteredTotalScore,
        itemCount: filteredItemCount,
        // هذه هي نتيجة المعادلة النهائية: المجموع ÷ عدد البنود
        finalResult: filteredItemCount ? round2(filteredTotalScore / filteredItemCount) : 0,
      },
    },
  });
});

module.exports = {
  getPostExamScale,
  updatePostExamScale,
  resetPostExamScale,
  getPreExamScale,
  updatePreExamScale,
  resetPreExamScale,
  listSurveys,
  getSurvey,
  getTemplate,
  createSurvey,
  updateSurvey,
  setActive,
  deleteSurvey,
  getResults,
};