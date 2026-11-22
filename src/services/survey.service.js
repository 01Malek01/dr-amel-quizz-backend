const { ApiError } = require('../utils/ApiError');
const { generateExamCode } = require('../utils/code');
const Survey = require('../models/Survey');
const SurveyQuestion = require('../models/SurveyQuestion');
const SurveyResponse = require('../models/SurveyResponse');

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

const assertCanAnswer = async (req, survey) => {
  if (!survey.isActive) {
    throw new ApiError(403, 'هذا المقياس غير متاح حاليًا.');
  }
  const existing = await SurveyResponse.findOne({
    survey: survey._id,
    user: req.user._id,
    source: 'standalone',
  });
  if (existing) {
    throw new ApiError(409, 'لقد أجبت على هذا المقياس من قبل.');
  }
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

/*
 * ينشر المقياس القبلي العام على كل روابط المقاييس القبلية: العنوان والتعليمات
 * والعبارات. العبارة التي بقي نصها كما هو تحتفظ بمعرّفها في كل رابط، فتبقى
 * الإجابات السابقة مرتبطة بها. النتائج السابقة لا تتغير (تُحسب من مجموعها المحفوظ).
 */
const applyScaleToAllSurveys = async ({ title, intro, items }) => {
  const surveys = await Survey.find({}).select('_id title intro');
  for (const survey of surveys) {
    const byText = new Map();
    (await SurveyQuestion.find({ survey: survey._id }).select('_id text')).forEach((q) => {
      if (!byText.has(q.text)) byText.set(q.text, q._id);
    });
    await saveQuestions(
      survey._id,
      items.map((text) => ({ _id: byText.get(text) || null, text }))
    );
    await Survey.updateOne({ _id: survey._id }, { title, intro });
  }
  return surveys.length;
};

module.exports = {
  applyScaleToAllSurveys,
  computeResult,
  ensureCode,
  assertCanAnswer,
  questionCountFor,
  sanitizeQuestions,
  saveQuestions,
};