const { ApiError } = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const NormalExam = require('../models/NormalExam');
const NormalQuestion = require('../models/NormalQuestion');
const NormalExamResult = require('../models/NormalExamResult');
const {
  getEffectiveActive,
  assertCanTake,
  computeGrade,
  sanitizeQuestions,
  questionCountFor,
} = require('../services/normalExam.service');

/*
 * ما يراه الطالب من نتيجته. إن أخفى المسؤول النتيجة يصله تأكيد التسليم فقط:
 * تُحذف الدرجة من الرد نفسه، لا من العرض وحده، فلا تظهر في أدوات المطوّر.
 */
const studentView = (exam, full) =>
  exam.showResult === false
    ? { resultId: full.resultId, examTitle: full.examTitle, submittedAt: full.submittedAt, hidden: true }
    : full;

const getMeta = asyncHandler(async (req, res) => {
  const exam = await NormalExam.findOne({ code: req.params.code });
  if (!exam) throw new ApiError(404, 'الاختبار غير موجود. تحقق من الرابط أو راجع المسؤول.');

  const questionCount = await questionCountFor(exam._id);

  // طالب أدّى الاختبار: تعرض الصفحة نتيجته بدل زر «ابدأ الاختبار»
  const mine = req.user
    ? await NormalExamResult.findOne({ exam: exam._id, user: req.user._id }).sort({ submittedAt: 1 })
    : null;

  res.json({
    success: true,
    data: {
      title: exam.title,
      description: exam.description,
      code: exam.code,
      totalGrade: exam.totalGrade,
      questionCount,
      allowSkip: !!exam.allowSkip,
      available: getEffectiveActive(exam),
      startsAt: exam.startsAt,
      endsAt: exam.endsAt,
      myResult: mine
        ? studentView(exam, {
            resultId: mine._id,
            examTitle: exam.title,
            correctCount: mine.correctCount,
            skippedCount: mine.skippedCount || 0,
            questionCount: mine.questionCount,
            grade: mine.grade,
            totalGrade: mine.totalGrade,
            percentage: mine.totalGrade ? Math.round((mine.grade / mine.totalGrade) * 100) : 0,
            submittedAt: mine.submittedAt,
          })
        : null,
    },
  });
});

const getQuestions = asyncHandler(async (req, res) => {
  const exam = await NormalExam.findOne({ code: req.params.code });
  if (!exam) throw new ApiError(404, 'الاختبار غير موجود');

  // يُرفض من أدّاه قبل أن يرى الأسئلة، لا بعد أن يجيب عنها كلها
  await assertCanTake(req, exam);

  const questions = await NormalQuestion.find({ exam: exam._id }).sort({ order: 1 });

  res.json({
    success: true,
    data: {
      examTitle: exam.title,
      examDescription: exam.description,
      totalGrade: exam.totalGrade,
      questionCount: questions.length,
      allowSkip: !!exam.allowSkip,
      questions: sanitizeQuestions(questions),
    },
  });
});

const submit = asyncHandler(async (req, res) => {
  const exam = await NormalExam.findOne({ code: req.params.code });
  if (!exam) throw new ApiError(404, 'الاختبار غير موجود');

  await assertCanTake(req, exam);

  const questions = await NormalQuestion.find({ exam: exam._id }).sort({ order: 1 });
  if (questions.length === 0) {
    throw new ApiError(400, 'لا توجد أسئلة في هذا الاختبار بعد');
  }

  const answers = Array.isArray(req.body.answers) ? req.body.answers : [];
  if (!exam.allowSkip && answers.length !== questions.length) {
    throw new ApiError(400, 'يجب الإجابة على جميع الأسئلة قبل التسليم');
  }

  let correctCount = 0;
  let skippedCount = 0;
  const answerDocs = [];

  for (const q of questions) {
    const chosen = answers.find(
      (a) => a && a.questionId && String(a.questionId) === String(q._id)
    );
    if (!chosen || !chosen.optionId) {
      // السؤال المتروك يُحسب خطأ إن كان التخطي مسموحًا، وإلا فالتسليم مرفوض
      if (!exam.allowSkip) {
        throw new ApiError(400, 'أجب على جميع الأسئلة قبل التسليم');
      }
      skippedCount += 1;
      answerDocs.push({ question: q._id, chosenOption: null, isCorrect: false, skipped: true });
      continue;
    }
    const option = q.options.id(chosen.optionId);
    if (!option) throw new ApiError(400, 'إجابة غير موجودة في أحد الأسئلة');

    const isCorrect = !!option.isCorrect;
    if (isCorrect) correctCount += 1;
    answerDocs.push({
      question: q._id,
      chosenOption: option._id,
      isCorrect,
      skipped: false,
    });
  }

  const grade = computeGrade({
    correctCount,
    questionCount: questions.length,
    totalGrade: exam.totalGrade,
  });

  let result;
  try {
    result = await NormalExamResult.create({
      exam: exam._id,
      user: req.user._id,
      answers: answerDocs,
      correctCount,
      skippedCount,
      questionCount: questions.length,
      grade,
      totalGrade: exam.totalGrade,
      submittedAt: new Date(),
    });
  } catch (err) {
    // تسليمان في اللحظة نفسها (تبويبان أو ضغطتان): قيد التفرّد يقبل الأول فقط
    if (err.code === 11000) {
      throw new ApiError(409, 'لقد أديت هذا الاختبار بالفعل، ولا يمكن إعادته.');
    }
    throw err;
  }

  res.status(201).json({
    success: true,
    data: studentView(exam, {
      resultId: result._id,
      examTitle: exam.title,
      correctCount,
      skippedCount,
      questionCount: questions.length,
      grade,
      totalGrade: exam.totalGrade,
      percentage: exam.totalGrade ? Math.round((grade / exam.totalGrade) * 100) : 0,
      submittedAt: result.submittedAt,
    }),
  });
});

module.exports = { getMeta, getQuestions, submit };