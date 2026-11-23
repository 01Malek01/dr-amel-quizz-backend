const { ApiError } = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const Survey = require('../models/Survey');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyResponse = require('../models/SurveyResponse');
const {
  availabilityOf,
  unavailableMessage,
  myStandaloneResponse,
  computeResult,
  assertCanAnswer,
  questionCountFor,
  sanitizeQuestions,
} = require('../services/survey.service');

const getMeta = asyncHandler(async (req, res) => {
  const survey = await Survey.findOne({ code: req.params.code }).populate('exam', 'title');
  if (!survey) throw new ApiError(404, 'المقياس غير موجود. تحقق من الرابط أو راجع المسؤول.');

  const questionCount = await questionCountFor(survey._id);
  const { available, reason } = availabilityOf(survey);
  // طالب أجاب من قبل: تعرض الصفحة ذلك بدل زر «ابدأ المقياس»
  const mine = req.user ? await myStandaloneResponse(survey, req.user) : null;

  res.json({
    success: true,
    data: {
      title: survey.title,
      intro: survey.intro,
      code: survey.code,
      examTitle: survey.exam?.title || '',
      questionCount,
      available,
      unavailableReason: reason,
      unavailableMessage: available ? null : unavailableMessage(survey, reason),
      startsAt: survey.startsAt,
      endsAt: survey.endsAt,
      myResponse: mine ? { submittedAt: mine.submittedAt } : null,
    },
  });
});

const getQuestions = asyncHandler(async (req, res) => {
  const survey = await Survey.findOne({ code: req.params.code });
  if (!survey) throw new ApiError(404, 'المقياس غير موجود');

  // من أجاب يُخبَر بذلك قبل أي شيء، ولا تُرسل إليه العبارات
  const existing = await myStandaloneResponse(survey, req.user);
  if (existing) {
    return res.json({
      success: true,
      data: { title: survey.title, alreadyAnswered: true, submittedAt: existing.submittedAt, questions: [] },
    });
  }

  const { available, reason } = availabilityOf(survey);
  if (!available) throw new ApiError(403, unavailableMessage(survey, reason));

  const questions = await SurveyQuestion.find({ survey: survey._id }).sort({ order: 1 });

  res.json({
    success: true,
    data: {
      title: survey.title,
      intro: survey.intro,
      questionCount: questions.length,
      questions: sanitizeQuestions(questions, survey.choices),
      alreadyAnswered: false,
    },
  });
});

const submit = asyncHandler(async (req, res) => {
  const survey = await Survey.findOne({ code: req.params.code });
  if (!survey) throw new ApiError(404, 'المقياس غير موجود');

  await assertCanAnswer(req, survey);

  const questions = await SurveyQuestion.find({ survey: survey._id }).sort({ order: 1 });
  if (questions.length === 0) {
    throw new ApiError(400, 'لا توجد بنود في هذا المقياس بعد');
  }

  const answers = Array.isArray(req.body.answers) ? req.body.answers : [];
  if (answers.length !== questions.length) {
    throw new ApiError(400, 'يجب الإجابة على جميع البنود قبل التسليم');
  }

  const choicesMap = new Map(survey.choices.map((c) => [String(c._id), c]));

  let totalScore = 0;
  const answerDocs = [];

  for (const q of questions) {
    const chosen = answers.find(
      (a) => a && a.questionId && String(a.questionId) === String(q._id)
    );
    if (!chosen || !chosen.choiceId) {
      throw new ApiError(400, 'أجب على جميع البنود قبل التسليم');
    }
    const choice = choicesMap.get(String(chosen.choiceId));
    if (!choice) throw new ApiError(400, 'اختيار غير موجود في أحد البنود');

    totalScore += choice.score;
    answerDocs.push({
      question: q._id,
      choiceLabel: choice.label,
      score: choice.score,
    });
  }

  const result = computeResult({ totalScore, questionCount: questions.length });

  let response;
  try {
    response = await SurveyResponse.create({
      survey: survey._id,
      user: req.user._id,
      source: 'standalone',
      answers: answerDocs,
      totalScore,
      questionCount: questions.length,
      result,
      submittedAt: new Date(),
    });
  } catch (err) {
    // تسليمان متزامنان: الفهرس الفريد يقبل الأول فقط
    if (err && err.code === 11000) {
      throw new ApiError(409, 'لقد أجبت على هذا المقياس من قبل، ولا يمكن الإجابة مرة أخرى.');
    }
    throw err;
  }

  res.status(201).json({
    success: true,
    data: {
      responseId: response._id,
      totalScore,
      questionCount: questions.length,
      result,
      submittedAt: response.submittedAt,
    },
  });
});

module.exports = { getMeta, getQuestions, submit };