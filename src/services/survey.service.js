const { ApiError } = require('../utils/ApiError');
const { generateExamCode } = require('../utils/code');
const Survey = require('../models/Survey');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyResponse = require('../models/SurveyResponse');
const { fmtArDate } = require('./normalExam.service');

const computeResult = ({ totalScore, questionCount }) => {
  if (!questionCount) return 0;
  return Math.round((totalScore / questionCount) * 100) / 100;
};

const ensureCode = async (survey) => {
  if (survey.code) return survey;
  let code = generateExamCode();
  while (await Survey.findOne({ code })) code = generateExamCode();
  survey.code = code;
  return survey;
};

/*
 * هل يُجاب عن المقياس الآن؟ مفعّل، وداخل موعده إن حُدد له موعد.
 * reason: 'inactive' | 'notStarted' | 'ended' | null
 */
const availabilityOf = (survey, now = Date.now()) => {
  if (!survey.isActive) return { available: false, reason: 'inactive' };
  if (survey.startsAt && now < new Date(survey.startsAt).getTime()) return { available: false, reason: 'notStarted' };
  if (survey.endsAt && now > new Date(survey.endsAt).getTime()) return { available: false, reason: 'ended' };
  return { available: true, reason: null };
};

const unavailableMessage = (survey, reason) => {
  if (reason === 'notStarted') return `لم يبدأ هذا المقياس بعد. يبدأ ${fmtArDate(survey.startsAt)}.`;
  if (reason === 'ended') return `انتهى وقت هذا المقياس (${fmtArDate(survey.endsAt)}).`;
  return 'هذا المقياس غير متاح حاليًا.';
};

const myStandaloneResponse = (survey, user) =>
  SurveyResponse.findOne({ survey: survey._id, user: user._id, source: 'standalone' });

// إجابة واحدة لكل طالب: من أجاب لا يعيد، ولو كان المقياس ما زال مفتوحًا
const assertCanAnswer = async (req, survey) => {
  if (await myStandaloneResponse(survey, req.user)) {
    throw new ApiError(409, 'لقد أجبت على هذا المقياس من قبل، ولا يمكن الإجابة مرة أخرى.');
  }
  const { available, reason } = availabilityOf(survey);
  if (!available) throw new ApiError(403, unavailableMessage(survey, reason));
};

const questionCountFor = async (surveyId) => SurveyQuestion.countDocuments({ survey: surveyId });

const sanitizeQuestions = (questions, choices) =>
  questions.map((q) => ({
    _id: q._id,
    order: q.order,
    text: q.text,
    choices: choices.map((c) => ({
      _id: c._id,
      label: c.label,
      score: c.score,
    })),
  }));

/*
 * يحفظ عبارات مقياس الرابط كاملة. تُتحقق كلها قبل أي كتابة، ويُحتفظ بمعرّف العبارة
 * غير المحذوفة (فالإجابات السابقة تشير إليه). المعرّف المكرر أو الغريب عن هذا
 * المقياس يصبح عبارة جديدة. النتائج السابقة لا تتأثر: تُحسب من المجموع المحفوظ معها.
 */
const saveQuestions = async (surveyId, questions) => {
  const items = (questions || []).map((raw, index) => {
    const text = String((raw && raw.text) || '').trim();
    if (!text) throw new ApiError(400, `البند ${index + 1} بدون نص`);
    return { id: raw && raw._id ? String(raw._id) : '', text };
  });

  const existing = new Set(
    (await SurveyQuestion.find({ survey: surveyId }).select('_id')).map((q) => String(q._id))
  );
  const claimed = new Set();
  const keptIds = [];

  for (const [index, item] of items.entries()) {
    if (/^[0-9a-f]{24}$/i.test(item.id) && existing.has(item.id) && !claimed.has(item.id)) {
      claimed.add(item.id);
      await SurveyQuestion.updateOne({ _id: item.id, survey: surveyId }, { order: index, text: item.text });
      keptIds.push(item.id);
    } else {
      const created = await SurveyQuestion.create({ survey: surveyId, order: index, text: item.text });
      keptIds.push(created._id);
    }
  }

  await SurveyQuestion.deleteMany({ survey: surveyId, _id: { $nin: keptIds } });
  return SurveyQuestion.find({ survey: surveyId }).sort({ order: 1 });
};

module.exports = {
  availabilityOf,
  unavailableMessage,
  myStandaloneResponse,
  computeResult,
  ensureCode,
  assertCanAnswer,
  questionCountFor,
  sanitizeQuestions,
  saveQuestions,
};