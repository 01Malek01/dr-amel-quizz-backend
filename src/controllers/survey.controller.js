const mongoose = require('mongoose');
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
} = require('../services/scaleDefinition.service');
const { POST_EXAM_SURVEY } = require('../constants');
const { assertValidWindow } = require('../services/normalExam.service');
const {
  availabilityOf,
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
        examTitle: survey.exam?.title || '',
        link: survey.code ? `/survey/${survey.code}` : null,
        ...availabilityOf(survey),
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
      examTitle: survey.exam?.title || '',
      questionCount: questions.length,
      responseCount,
      link: survey.code ? `/survey/${survey.code}` : null,
      ...availabilityOf(survey),
      questions,
    },
  });
});

/*
 * المقاييس القبلية: يُنشئ المسؤول ما شاء منها، لكل مقياس عنوانه وتعليماته وعباراته
 * (10 أو 20 أو غير ذلك) ورابطه ونتائجه. ربطه باختبار اختياري، ويمكن ربط أكثر من مقياس
 * بالاختبار نفسه. الاختيارات الخمسة ودرجاتها ثابتة في كل المقاييس.
 * القالب الذي يبدأ منه المقياس الجديد: العبارات العشرون الأصلية.
 */
const DEFAULT_TEMPLATE = {
  title: POST_EXAM_SURVEY.title,
  intro: POST_EXAM_SURVEY.intro,
  choices: POST_EXAM_SURVEY.choices,
  items: POST_EXAM_SURVEY.items,
};

// exam: معرّف اختبار، أو null/'' لمقياس غير مرتبط باختبار
const resolveExam = async (exam) => {
  if (exam === null || exam === '') return null;
  if (!mongoose.isValidObjectId(exam)) throw new ApiError(404, 'الاختبار غير موجود');
  const examDoc = await Exam.findById(exam);
  if (!examDoc) throw new ApiError(404, 'الاختبار غير موجود');
  return examDoc;
};

const getTemplate = asyncHandler(async (req, res) => {
  res.json({ success: true, data: DEFAULT_TEMPLATE });
});

const createSurvey = asyncHandler(async (req, res) => {
  const { exam = null, title, intro, items, startsAt = null, endsAt = null } = req.body || {};

  // يُتحقق من كل شيء قبل الإنشاء؛ ما لم يُرسل يؤخذ من القالب
  const content = normalizeScaleInput({
    title: title !== undefined ? title : DEFAULT_TEMPLATE.title,
    intro: intro !== undefined ? intro : DEFAULT_TEMPLATE.intro,
    items: items !== undefined ? items : DEFAULT_TEMPLATE.items,
  });
  const examDoc = await resolveExam(exam);
  assertValidWindow(startsAt, endsAt);

  let survey = await Survey.create({
    title: content.title,
    intro: content.intro,
    exam: examDoc ? examDoc._id : null,
    startsAt: startsAt || null,
    endsAt: endsAt || null,
    choices: DEFAULT_TEMPLATE.choices.map((c) => ({ label: c.label, score: c.score })),
    isPredefined: true,
    isActive: true,
    createdBy: req.user._id,
  });

  survey = await ensureCode(survey);
  await survey.save();

  await saveQuestions(survey._id, content.items.map((it) => ({ _id: null, text: it.text })));

  const questionCount = await questionCountFor(survey._id);
  res.status(201).json({
    success: true,
    data: {
      ...survey.toObject(),
      questionCount,
      examTitle: examDoc ? examDoc.title : '',
      link: `/survey/${survey.code}`,
    },
  });
});

// نسخة جديدة من مقياس موجود: العنوان والتعليمات والعبارات والاختبار المرتبط.
// تبدأ معطلة وبلا موعد ولا إجابات، وبرابط جديد، فيعدّلها المسؤول ثم يفعّلها.
const duplicateSurvey = asyncHandler(async (req, res) => {
  const source = await Survey.findById(req.params.id).populate('exam', 'title');
  if (!source) throw new ApiError(404, 'المقياس غير موجود');

  let copy = await Survey.create({
    title: `${source.title} (نسخة)`,
    intro: source.intro || '',
    exam: source.exam ? source.exam._id : null,
    startsAt: null,
    endsAt: null,
    choices: source.choices.map((c) => ({ label: c.label, score: c.score })),
    isPredefined: source.isPredefined,
    isActive: false,
    createdBy: req.user._id,
  });
  copy = await ensureCode(copy);
  await copy.save();

  const items = await SurveyQuestion.find({ survey: source._id }).sort({ order: 1 });
  await saveQuestions(copy._id, items.map((q) => ({ _id: null, text: q.text })));

  res.status(201).json({
    success: true,
    data: {
      ...copy.toObject(),
      questionCount: items.length,
      examTitle: source.exam ? source.exam.title : '',
      link: `/survey/${copy.code}`,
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

  const { exam, title, intro, items, startsAt, endsAt } = req.body;
  if (
    [exam, items, title, intro, startsAt, endsAt].every((v) => v === undefined)
  ) {
    throw new ApiError(400, 'لا يوجد ما يُحفظ');
  }

  // الموعد: undefined = بلا تغيير · null = بلا موعد
  const nextStart = startsAt !== undefined ? startsAt || null : survey.startsAt;
  const nextEnd = endsAt !== undefined ? endsAt || null : survey.endsAt;
  assertValidWindow(nextStart, nextEnd);

  // exam: undefined = بلا تغيير · null أو '' = فك الربط · معرّف = ربط بهذا الاختبار
  const examDoc = exam !== undefined ? await resolveExam(exam) : undefined;

  let content = null;
  if (items !== undefined || title !== undefined || intro !== undefined) {
    const current = await SurveyQuestion.find({ survey: survey._id }).sort({ order: 1 });
    content = normalizeScaleInput({
      title: title !== undefined ? title : survey.title,
      intro: intro !== undefined ? intro : survey.intro,
      items: items !== undefined ? items : current.map((q) => ({ _id: q._id, text: q.text })),
    });
  }

  if (examDoc !== undefined) survey.exam = examDoc ? examDoc._id : null;
  survey.startsAt = nextStart;
  survey.endsAt = nextEnd;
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
      examTitle: populated.exam?.title || '',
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
    // درجة الطالب في كل عبارة: { معرّف العبارة: الدرجة }
    answers: Object.fromEntries((r.answers || []).map((a) => [String(a.question), a.score])),
  }));

  // نتيجة كل عبارة من عبارات المقياس الحالية: متوسطها وعدد من اختار كل اختيار
  const questions = await SurveyQuestion.find({ survey: survey._id }).sort({ order: 1 });
  const itemStats = questions.map((q, index) => {
    const id = String(q._id);
    const counts = Object.fromEntries((survey.choices || []).map((c) => [String(c.score), 0]));
    let sum = 0;
    let answered = 0;
    for (const row of data) {
      const score = row.answers[id];
      if (score === undefined) continue;
      answered += 1;
      sum += Number(score) || 0;
      counts[String(score)] = (counts[String(score)] || 0) + 1;
    }
    return { questionId: id, number: index + 1, text: q.text, answered, average: answered ? round2(sum / answered) : 0, counts };
  });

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
        examTitle: survey.exam?.title || '',
        questionCount: itemCount,
        responseCount: allResponses.length,
      },
      results: data,
      byStudent,
      questions: questions.map((q) => ({ _id: q._id, text: q.text })),
      itemStats,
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
  listSurveys,
  getSurvey,
  getTemplate,
  createSurvey,
  duplicateSurvey,
  updateSurvey,
  setActive,
  deleteSurvey,
  getResults,
};