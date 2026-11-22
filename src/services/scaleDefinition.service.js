const { ApiError } = require('../utils/ApiError');
const Setting = require('../models/Setting');
const { POST_EXAM_SURVEY } = require('../constants');

const POST_EXAM_KEY = 'postExamSurvey';
const PRE_EXAM_KEY = 'preExamSurvey';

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

/*
 * مقياس عام محفوظ في الإعدادات: ما حفظه المسؤول، أو الافتراضي إن لم يعدّله بعد.
 * المقياس البعدي (بعد نتيجة كل اختبار تغذية راجعة) والمقياس القبلي (روابط المقاييس
 * القبلية كلها) يعملان بالطريقة نفسها.
 */
const scaleSetting = (key, defaults) => {
  const get = async () => {
    let saved = null;
    try {
      const raw = await Setting.get(key);
      saved = raw ? JSON.parse(raw) : null;
    } catch {
      saved = null;
    }
    const items = Array.isArray(saved?.items) && saved.items.length > 0 ? saved.items : defaults.items;
    return {
      title: saved?.title || defaults.title,
      intro: typeof saved?.intro === 'string' ? saved.intro : defaults.intro,
      items,
      choices: defaults.choices,
      customized: !!saved,
    };
  };

  const save = async (input) => {
    const clean = normalizeScaleInput(input);
    await Setting.findOneAndUpdate(
      { key },
      { value: JSON.stringify({ title: clean.title, intro: clean.intro, items: clean.items.map((it) => it.text) }) },
      { upsert: true }
    );
    return get();
  };

  const reset = async () => {
    await Setting.deleteOne({ key });
    return get();
  };

  return { get, save, reset };
};

const postExam = scaleSetting(POST_EXAM_KEY, POST_EXAM_SURVEY);
// المقياس القبلي يبدأ افتراضيًا بعبارات المقياس البعدي الأصلية نفسها
const preExam = scaleSetting(PRE_EXAM_KEY, POST_EXAM_SURVEY);

module.exports = {
  normalizeScaleInput,
  getPostExamSurvey: postExam.get,
  savePostExamSurvey: postExam.save,
  resetPostExamSurvey: postExam.reset,
  getPreExamSurvey: preExam.get,
  savePreExamSurvey: preExam.save,
  resetPreExamSurvey: preExam.reset,
};
