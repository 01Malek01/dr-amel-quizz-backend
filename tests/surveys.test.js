const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');

const { boot, shutdown, client, makeUsers, makeFeedbackExam, MISSING_ID } = require('./helpers');
const SurveyResponse = require('../src/models/SurveyResponse');
const { POST_EXAM_SURVEY } = require('../src/constants');

// رابط المقياس القبلي يبدأ بنسخة من المقياس البعدي
const N = POST_EXAM_SURVEY.items.length;

let request;
let users;
let fixture;
let surveyId;
let surveyCode;
let itemIds = [];
let choiceIds = [];

before(async () => {
  request = client(await boot('dq_test_surveys'));
  users = await makeUsers();
  fixture = await makeFeedbackExam({ questionCount: 2, code: 'SVEXAM1' });
});

after(shutdown);

const asAdmin = (path, opts = {}) => request(path, { ...opts, token: users.adminToken });

const choiceIdForScore = (score) =>
  choiceIds[POST_EXAM_SURVEY.choices.findIndex((c) => c.score === score)];

describe('المقياس المحدد مسبقًا', () => {
  test('قالب المقياس متاح للمسؤول', async () => {
    const res = await asAdmin('/surveys/template');
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.data.title, POST_EXAM_SURVEY.title);
    assert.equal(res.body.data.items.length, N);
    assert.deepEqual(
      res.body.data.choices.map((c) => c.score),
      [5, 4, 3, 2, 1]
    );
  });

  test('القالب محمي عن الطلاب', async () => {
    assert.equal((await request('/surveys/template', { token: users.studentToken })).status, 403);
  });

  test('إنشاء الرابط يحتاج الاختبار فقط', async () => {
    const res = await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: String(fixture.exam._id) },
    });
    assert.equal(res.status, 201, res.body.message);
    surveyId = res.body.data._id;
    surveyCode = res.body.data.code;

    assert.ok(surveyCode, 'يجب توليد رمز للرابط');
    assert.equal(res.body.data.link, `/survey/${surveyCode}`);
    assert.equal(res.body.data.title, POST_EXAM_SURVEY.title);
    assert.equal(res.body.data.intro, POST_EXAM_SURVEY.intro);
    assert.equal(res.body.data.isActive, true, 'الرابط يعمل فور إنشائه');
    assert.equal(res.body.data.questionCount, N);
  });

  test('المقياس المُنشأ يطابق القالب حرفيًا', async () => {
    const res = await asAdmin(`/surveys/${surveyId}`);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.data.questions.map((q) => q.text),
      POST_EXAM_SURVEY.items
    );
    assert.deepEqual(
      res.body.data.choices.map((c) => [c.label, c.score]),
      POST_EXAM_SURVEY.choices.map((c) => [c.label, c.score])
    );
    itemIds = res.body.data.questions.map((q) => String(q._id));
    choiceIds = res.body.data.choices.map((c) => String(c._id));
  });

  test('لا يمكن تغيير العنوان أو الاختيارات عند الإنشاء', async () => {
    const other = await makeFeedbackExam({ questionCount: 1, code: 'SVEXAMX' });
    const res = await asAdmin('/surveys', {
      method: 'POST',
      body: {
        exam: String(other.exam._id),
        title: 'عنوان مخصص',
        intro: 'تعليمات مخصصة',
        choices: [
          { label: 'أ', score: 9 },
          { label: 'ب', score: 8 },
        ],
      },
    });
    assert.equal(res.status, 201, res.body.message);
    assert.equal(res.body.data.title, POST_EXAM_SURVEY.title);
    assert.equal(res.body.data.intro, POST_EXAM_SURVEY.intro);
    assert.equal(res.body.data.choices.length, 5);
    await asAdmin(`/surveys/${res.body.data._id}`, { method: 'DELETE' });
  });

  test('بدون اختبار يرفض بـ400', async () => {
    const res = await asAdmin('/surveys', { method: 'POST', body: {} });
    assert.equal(res.status, 400);
  });

  test('اختبار غير موجود يرفض بـ404', async () => {
    const res = await asAdmin('/surveys', { method: 'POST', body: { exam: MISSING_ID } });
    assert.equal(res.status, 404);
  });

  test('رابط ثانٍ لنفس الاختبار يرفض بـ409', async () => {
    const res = await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: String(fixture.exam._id) },
    });
    assert.equal(res.status, 409);
  });

  test('تعديل البنود لم يعد متاحًا', async () => {
    const res = await asAdmin(`/surveys/${surveyId}/questions`, {
      method: 'PUT',
      body: { questions: [{ _id: null, text: 'بند دخيل' }] },
    });
    assert.equal(res.status, 404);
  });

  test('تغيير الاختبار المرتبط', async () => {
    const second = await makeFeedbackExam({ questionCount: 1, code: 'SVEXAM2' });

    const moved = await asAdmin(`/surveys/${surveyId}`, {
      method: 'PUT',
      body: { exam: String(second.exam._id), title: 'محاولة تغيير العنوان' },
    });
    assert.equal(moved.status, 200, moved.body.message);
    assert.equal(String(moved.body.data.exam._id), String(second.exam._id));
    assert.equal(moved.body.data.title, 'محاولة تغيير العنوان', 'العنوان أصبح قابلًا للتعديل');
    assert.equal(moved.body.data.questionCount, N, 'تغيير العنوان لا يمس العبارات');

    const back = await asAdmin(`/surveys/${surveyId}`, {
      method: 'PUT',
      body: { exam: String(fixture.exam._id), title: POST_EXAM_SURVEY.title },
    });
    assert.equal(back.status, 200, back.body.message);
  });

  test('نقل الرابط إلى اختبار له رابط يرفض بـ409', async () => {
    const third = await makeFeedbackExam({ questionCount: 1, code: 'SVEXAM3' });
    const taken = await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: String(third.exam._id) },
    });
    assert.equal(taken.status, 201, taken.body.message);

    const res = await asAdmin(`/surveys/${surveyId}`, {
      method: 'PUT',
      body: { exam: String(third.exam._id) },
    });
    assert.equal(res.status, 409);

    await asAdmin(`/surveys/${taken.body.data._id}`, { method: 'DELETE' });
  });
});

describe('المقياس عبر الرابط المستقل', () => {
  test('بيانات المقياس متاحة بدون تسجيل دخول', async () => {
    const res = await request(`/survey/${surveyCode}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.questionCount, N);
    assert.equal(res.body.data.title, POST_EXAM_SURVEY.title);
  });

  test('رمز غير موجود يعيد 404', async () => {
    assert.equal((await request('/survey/NOPE0000')).status, 404);
  });

  test('البنود تحتاج تسجيل دخول', async () => {
    assert.equal((await request(`/survey/${surveyCode}/questions`)).status, 401);
  });

  test('الطالب يجيب على كل البنود', async () => {
    const res = await request(`/survey/${surveyCode}/submit`, {
      method: 'POST',
      token: users.studentToken,
      body: {
        answers: itemIds.map((id) => ({ questionId: id, choiceId: choiceIdForScore(5) })),
      },
    });
    assert.equal(res.status, 201, res.body.message);
    assert.equal(res.body.data.totalScore, 5 * N);
    assert.equal(res.body.data.questionCount, N);
    assert.equal(res.body.data.result, 5);
  });

  test('لا يمكن الإجابة مرتين عبر الرابط (409)', async () => {
    const res = await request(`/survey/${surveyCode}/submit`, {
      method: 'POST',
      token: users.studentToken,
      body: { answers: itemIds.map((id) => ({ questionId: id, choiceId: choiceIdForScore(5) })) },
    });
    assert.equal(res.status, 409);
  });

  test('إجابات ناقصة أو خيارات غير صالحة ترفض', async () => {
    const created = await asAdmin('/users', {
      method: 'POST',
      body: { name: 'طالب للتحقق', username: 'svcheck', password: 'pass1234', role: 'student' },
    });
    assert.equal(created.status, 201, created.body.message);
    const token = (
      await request('/auth/login', {
        method: 'POST',
        body: { identifier: 'svcheck', password: 'pass1234' },
      })
    ).body.token;

    for (const answers of [
      [],
      [{ questionId: itemIds[0], choiceId: choiceIds[0] }],
      itemIds.map((id) => ({ questionId: id, choiceId: MISSING_ID })),
      itemIds.map((id) => ({ questionId: id })),
      'nonsense',
    ]) {
      const res = await request(`/survey/${surveyCode}/submit`, {
        method: 'POST',
        token,
        body: { answers },
      });
      assert.ok(res.status >= 400 && res.status < 500, `${JSON.stringify(answers)} -> ${res.status}`);
    }
  });
});

describe('نتائج الرابط', () => {
  test('صفحة المقاييس القبلية تعرض إجابة الرابط', async () => {
    const res = await asAdmin(`/surveys/${surveyId}/results`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.results.length, 1);
    assert.equal(res.body.data.summary.totalScore, 5 * N);
    assert.equal(res.body.data.summary.itemCount, N);
    assert.equal(res.body.data.summary.finalResult, 5);
  });

  test('طالب آخر يجيب على الرابط نفسه', async () => {
    const fresh = await asAdmin('/users', {
      method: 'POST',
      body: { name: 'طالب ثانٍ', username: 'stu2', password: 'pass1234', role: 'student' },
    });
    assert.equal(fresh.status, 201, fresh.body.message);

    const login = await request('/auth/login', {
      method: 'POST',
      body: { identifier: 'stu2', password: 'pass1234' },
    });
    assert.equal(login.status, 200);

    const viaLink = await request(`/survey/${surveyCode}/submit`, {
      method: 'POST',
      token: login.body.token,
      body: { answers: itemIds.map((id) => ({ questionId: id, choiceId: choiceIdForScore(4) })) },
    });
    assert.equal(viaLink.status, 201, viaLink.body.message);
  });

  test('تصفية النتائج باسم الطالب لا تسبب 500', async () => {
    for (const q of ['طالب', 'stu2', '((', 'no-such-name', MISSING_ID]) {
      const res = await asAdmin(`/surveys/${surveyId}/results?student=${encodeURIComponent(q)}`);
      assert.ok(res.status < 500, `${q} -> ${res.status} ${res.body.message}`);
    }
  });
});

describe('إيقاف الرابط وحذفه', () => {
  test('الرابط المعطّل يرفض الإجابة', async () => {
    await asAdmin(`/surveys/${surveyId}/active`, { method: 'POST', body: { active: false } });
    const res = await request(`/survey/${surveyCode}/questions`, { token: users.studentToken });
    assert.equal(res.status, 403);
  });

  test('الحذف يزيل المقياس ونتائجه ويحرّر الاختبار لرابط جديد', async () => {
    const res = await asAdmin(`/surveys/${surveyId}`, { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.equal(await SurveyResponse.countDocuments({ survey: surveyId }), 0);
    assert.equal((await asAdmin(`/surveys/${surveyId}`)).status, 404);

    const again = await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: String(fixture.exam._id) },
    });
    assert.equal(again.status, 201, 'بعد الحذف يمكن إنشاء رابط جديد للاختبار نفسه');
  });
});

describe('تعديل عبارات رابط المقياس القبلي', () => {
  let editId;
  let editCode;
  let keptIds;

  before(async () => {
    const exam = await makeFeedbackExam({ questionCount: 1, code: 'SVEDIT1' });
    const created = await asAdmin('/surveys', { method: 'POST', body: { exam: String(exam.exam._id) } });
    editId = created.body.data._id;
    editCode = created.body.data.code;
  });

  test('إضافة عبارة وحذف أخرى وإعادة صياغة ثالثة والترتيب', async () => {
    const current = (await asAdmin(`/surveys/${editId}`)).body.data.questions;
    const items = [
      { _id: current[1]._id, text: 'عبارة معاد صياغتها' }, // كانت الثانية، أصبحت الأولى
      { _id: current[0]._id, text: current[0].text },
      { _id: null, text: 'عبارة جديدة تمامًا' },
    ];
    const res = await asAdmin(`/surveys/${editId}`, {
      method: 'PUT',
      body: { title: 'مقياس قبلي معدّل', intro: 'تعليمات جديدة', items },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.data.title, 'مقياس قبلي معدّل');
    assert.equal(res.body.data.intro, 'تعليمات جديدة');
    assert.deepEqual(res.body.data.questions.map((q) => q.text), ['عبارة معاد صياغتها', current[0].text, 'عبارة جديدة تمامًا']);
    assert.equal(String(res.body.data.questions[0]._id), String(current[1]._id), 'المعرّف محفوظ عند إعادة الصياغة');
    keptIds = res.body.data.questions.map((q) => String(q._id));
  });

  test('الطالب يرى العبارات المعدّلة ويجيب عنها', async () => {
    const pub = await request(`/survey/${editCode}/questions`, { token: users.studentToken });
    assert.equal(pub.status, 200, pub.body.message);
    assert.equal(pub.body.data.title, 'مقياس قبلي معدّل');
    assert.equal(pub.body.data.questionCount, 3);
    const choices = pub.body.data.questions[0].choices;
    const top = choices.find((c) => c.score === 5)._id;
    const res = await request(`/survey/${editCode}/submit`, {
      method: 'POST',
      token: users.studentToken,
      body: { answers: keptIds.map((id) => ({ questionId: id, choiceId: top })) },
    });
    assert.equal(res.status, 201, res.body.message);
    assert.equal(res.body.data.result, 5);
  });

  test('تعديل العبارات بعد الإجابات لا يغيّر النتائج السابقة', async () => {
    const res = await asAdmin(`/surveys/${editId}`, {
      method: 'PUT',
      body: { items: [{ _id: null, text: 'عبارة وحيدة' }] },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.data.questionCount, 1);
    const results = await asAdmin(`/surveys/${editId}/results`);
    assert.equal(results.body.data.summary.itemCount, 3, 'الإجابة السابقة محسوبة على عباراتها الثلاث');
    assert.equal(results.body.data.summary.finalResult, 5);
  });

  test('عبارات فارغة أو مكررة أو قائمة بلا عبارات ترفض دون تغيير شيء', async () => {
    for (const items of [[], [{ text: '   ' }], [{ text: 'أ' }, { text: 'أ' }], 'نص']) {
      const res = await asAdmin(`/surveys/${editId}`, { method: 'PUT', body: { items } });
      assert.equal(res.status, 400, `${JSON.stringify(items)} -> ${res.status}`);
    }
    const still = await asAdmin(`/surveys/${editId}`);
    assert.deepEqual(still.body.data.questions.map((q) => q.text), ['عبارة وحيدة']);
  });

  test('الطالب لا يعدّل المقياس', async () => {
    const res = await request(`/surveys/${editId}`, {
      method: 'PUT',
      token: users.studentToken,
      body: { items: [{ text: 'تلاعب' }] },
    });
    assert.equal(res.status, 403);
  });
});

describe('تعديل المقياس البعدي', () => {
  test('المسؤول يقرأ المقياس البعدي الحالي', async () => {
    const res = await asAdmin('/surveys/post-exam-scale');
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.data.items, POST_EXAM_SURVEY.items);
    assert.equal(res.body.data.customized, false);
  });

  test('المسؤول يعدّله، والطالب يراه في الاختبار', async () => {
    const res = await asAdmin('/surveys/post-exam-scale', {
      method: 'PUT',
      body: { title: 'مقياس بعدي معدّل', intro: 'تعليمات', items: ['عبارة بعدية 1', 'عبارة بعدية 2'] },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.data.items, ['عبارة بعدية 1', 'عبارة بعدية 2']);
    assert.equal(res.body.data.customized, true);

    await makeFeedbackExam({ questionCount: 1, code: 'POSTED1' });
    const start = await request('/exam/POSTED1/start', { method: 'POST', token: users.studentToken });
    assert.deepEqual(start.body.data.postSurvey.items, ['عبارة بعدية 1', 'عبارة بعدية 2']);
    assert.match(start.body.data.postSurvey.title, /مقياس بعدي معدّل/);

    const template = await asAdmin('/surveys/template');
    assert.deepEqual(template.body.data.items, POST_EXAM_SURVEY.items, 'المقياس القبلي مستقل عن البعدي');
  });

  test('قيم غير صالحة ترفض', async () => {
    for (const body of [{ title: 'ع', items: [] }, { title: '', items: ['أ'] }, { title: 'ع', items: ['أ', 'أ'] }, { title: 'ع' }]) {
      assert.equal((await asAdmin('/surveys/post-exam-scale', { method: 'PUT', body })).status, 400, JSON.stringify(body));
    }
  });

  test('الطالب لا يقرأ ولا يعدّل المقياس البعدي', async () => {
    assert.equal((await request('/surveys/post-exam-scale', { token: users.studentToken })).status, 403);
    const res = await request('/surveys/post-exam-scale', {
      method: 'PUT',
      token: users.studentToken,
      body: { title: 'ع', items: ['تلاعب'] },
    });
    assert.equal(res.status, 403);
  });

  test('الاستعادة تعيد العبارات الافتراضية', async () => {
    const res = await asAdmin('/surveys/post-exam-scale', { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.items, POST_EXAM_SURVEY.items);
  });
});

describe('تعديل المقياس القبلي لكل الروابط', () => {
  let linkA;
  let linkB;
  let codeA;
  let keptId;

  before(async () => {
    const a = await makeFeedbackExam({ questionCount: 1, code: 'PREALL1' });
    const b = await makeFeedbackExam({ questionCount: 1, code: 'PREALL2' });
    const ra = await asAdmin('/surveys', { method: 'POST', body: { exam: String(a.exam._id) } });
    const rb = await asAdmin('/surveys', { method: 'POST', body: { exam: String(b.exam._id) } });
    linkA = ra.body.data._id;
    codeA = ra.body.data.code;
    linkB = rb.body.data._id;
  });

  test('المسؤول يقرأ المقياس القبلي الحالي وعدد الروابط', async () => {
    const res = await asAdmin('/surveys/pre-exam-scale');
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.data.items, POST_EXAM_SURVEY.items);
    assert.equal(res.body.data.customized, false);
    assert.ok(res.body.data.linkCount >= 2);
  });

  test('الحفظ يسري على كل الروابط ويحتفظ بمعرّف العبارة التي لم يتغير نصها', async () => {
    const before = (await asAdmin(`/surveys/${linkA}`)).body.data.questions;
    keptId = String(before[2]._id);

    // الطالب يجيب عن الرابط أ قبل التعديل
    const pub = await request(`/survey/${codeA}/questions`, { token: users.studentToken });
    const top = pub.body.data.questions[0].choices.find((c) => c.score === 5)._id;
    const answered = await request(`/survey/${codeA}/submit`, {
      method: 'POST',
      token: users.studentToken,
      body: { answers: pub.body.data.questions.map((q) => ({ questionId: q._id, choiceId: top })) },
    });
    assert.equal(answered.status, 201, answered.body.message);

    const items = ['عبارة قبلية عامة جديدة', POST_EXAM_SURVEY.items[2]];
    const res = await asAdmin('/surveys/pre-exam-scale', {
      method: 'PUT',
      body: { title: 'مقياس قبلي عام', intro: 'تعليمات قبلية', items },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.data.customized, true);
    assert.ok(res.body.data.appliedTo >= 2);

    for (const id of [linkA, linkB]) {
      const link = (await asAdmin(`/surveys/${id}`)).body.data;
      assert.equal(link.title, 'مقياس قبلي عام');
      assert.equal(link.intro, 'تعليمات قبلية');
      assert.deepEqual(link.questions.map((q) => q.text), items);
    }
    const afterA = (await asAdmin(`/surveys/${linkA}`)).body.data.questions;
    assert.equal(String(afterA[1]._id), keptId, 'العبارة التي لم يتغير نصها تحتفظ بمعرّفها');

    const results = await asAdmin(`/surveys/${linkA}/results`);
    assert.equal(results.body.data.summary.finalResult, 5, 'النتيجة السابقة لم تتغير');
    assert.equal(results.body.data.summary.itemCount, N);
  });

  test('الروابط الجديدة تبدأ من المقياس القبلي المعدّل', async () => {
    const template = await asAdmin('/surveys/template');
    assert.deepEqual(template.body.data.items, ['عبارة قبلية عامة جديدة', POST_EXAM_SURVEY.items[2]]);
    const c = await makeFeedbackExam({ questionCount: 1, code: 'PREALL3' });
    const created = await asAdmin('/surveys', { method: 'POST', body: { exam: String(c.exam._id) } });
    assert.equal(created.body.data.title, 'مقياس قبلي عام');
    assert.equal(created.body.data.questionCount, 2);
  });

  test('قيم غير صالحة ترفض ولا تغيّر الروابط', async () => {
    for (const body of [{ title: 'ع', items: [] }, { title: '', items: ['أ'] }, { title: 'ع', items: ['أ', 'أ'] }]) {
      assert.equal((await asAdmin('/surveys/pre-exam-scale', { method: 'PUT', body })).status, 400, JSON.stringify(body));
    }
    const link = (await asAdmin(`/surveys/${linkB}`)).body.data;
    assert.equal(link.questionCount, 2);
  });

  test('الطالب لا يقرأ ولا يعدّل المقياس القبلي', async () => {
    assert.equal((await request('/surveys/pre-exam-scale', { token: users.studentToken })).status, 403);
    const res = await request('/surveys/pre-exam-scale', {
      method: 'PUT',
      token: users.studentToken,
      body: { title: 'ع', items: ['تلاعب'] },
    });
    assert.equal(res.status, 403);
  });

  test('الاستعادة تعيد العبارات الافتراضية لكل الروابط', async () => {
    const res = await asAdmin('/surveys/pre-exam-scale', { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.items, POST_EXAM_SURVEY.items);
    const link = (await asAdmin(`/surveys/${linkB}`)).body.data;
    assert.deepEqual(link.questions.map((q) => q.text), POST_EXAM_SURVEY.items);
  });
});
