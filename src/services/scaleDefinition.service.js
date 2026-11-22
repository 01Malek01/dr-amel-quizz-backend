const { ApiError } = require('../utils/ApiError');
const Setting = require('../models/Setting');
const { POST_EXAM_SURVEY } = require('../constants');

const POST_EXAM_KEY = 'postExamSurvey';

const MAX_ITEMS = 100;
const MAX_ITEM_LENGTH = 600;
const MAX_TITLE_LENGTH = 200;
const MAX_INTRO_LENGTH = 6000;

/*
 * يتحقق من مقياس كتبه المسؤول ويُرجعه نظيفًا. الاختيارات ودرجاتها ثابتة لا تُعدَّل
 * هنا، حتى تبقى النتائج (المجموع ÷ عدد البنود) قابلة للمقارنة بين المقاييس.
 * items: نصوص أو { _id, text }. الأسطر الفارغة تُهمل.
 */
const normalizeScaleInput = ({ title, intro, items }, { requireTitle = true } = {}) => {
  const cleanTitle = String(title ?? '').trim();
  if (requireTitle && !cleanTitle) throw new ApiError(400, 'عنوان المقياس مطلوب');
  if (cleanTitle.length > MAX_TITLE_LENGTH) throw new ApiError(400, 'عنوان المقياس طويل جدًا');

  const cleanIntro = String(intro ?? '').trim();
  if (cleanIntro.length > MAX_INTRO_LENGTH) throw new ApiError(400, 'تعليمات المقياس طويلة جدًا');

  if (!Array.isArray(items)) throw new ApiError(400, 'أرسل عبارات المقياس');
  const cleanItems = items
    .map((it) => ({
      _id: it && typeof it === 'object' ? it._id || null : null,
      text: String(it && typeof it === 'object' ? it.text ?? '' : it ?? '').trim(),
    }))
    .filter((it) => it.text);

  if (cleanItems.length === 0) throw new ApiError(400, 'أضف عبارة واحدة على الأقل');
  if (cleanItems.length > MAX_ITEMS) throw new ApiError(400, `الحد الأقصى ${MAX_ITEMS} عبارة`);

  const seen = new Set();
  cleanItems.forEach((it, i) => {
    if (it.text.length > MAX_ITEM_LENGTH) throw new ApiError(400, `العبارة ${i + 1} طويلة جدًا`);
    if (seen.has(it.text)) throw new ApiError(400, `العبارة ${i + 1} مكررة`);
    seen.add(it.text);
  });

  return { title: cleanTitle, intro: cleanIntro, items: cleanItems };
};

// المقياس البعدي الحالي: ما حفظه المسؤول، أو العبارات الافتراضية إن لم يعدّلها بعد
const getPostExamSurvey = async () => {
  let saved = null;
  try {
    const raw = await Setting.get(POST_EXAM_KEY);
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  const items = Array.isArray(saved?.items) && saved.items.length > 0 ? saved.items : POST_EXAM_SURVEY.items;
  return {
    title: saved?.title || POST_EXAM_SURVEY.title,
    intro: typeof saved?.intro === 'string' ? saved.intro : POST_EXAM_SURVEY.intro,
    items,
    choices: POST_EXAM_SURVEY.choices,
    customized: !!saved,
  };
};

const savePostExamSurvey = async (input) => {
  const clean = normalizeScaleInput(input);
  await Setting.findOneAndUpdate(
    { key: POST_EXAM_KEY },
    { value: JSON.stringify({ title: clean.title, intro: clean.intro, items: clean.items.map((it) => it.text) }) },
    { upsert: true }
  );
  return getPostExamSurvey();
};

const resetPostExamSurvey = async () => {
  await Setting.deleteOne({ key: POST_EXAM_KEY });
  return getPostExamSurvey();
};

module.exports = {
  normalizeScaleInput,
  getPostExamSurvey,
  savePostExamSurvey,
  resetPostExamSurvey,
};
