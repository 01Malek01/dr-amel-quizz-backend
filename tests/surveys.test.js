const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');

const { boot, shutdown, client, makeUsers, makeFeedbackExam, MISSING_ID } = require('./helpers');
const SurveyResponse = require('../src/models/SurveyResponse');
const User = require('../src/models/User');
const { signToken } = require('../src/utils/jwt');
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
let otherToken; // طالب ثانٍ لم يُجب عن شيء بعد

before(async () => {
  request = client(await boot('dq_test_surveys'));
  users = await makeUsers();
  fixture = await makeFeedbackExam({ questionCount: 2, code: 'SVEXAM1' });
  const other = await User.create({
    name: 'طالب ثانٍ',
    username: 'surveystudent2',
    password: 'pass1234',
    role: 'student',
  });
  otherToken = signToken(other);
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

  test('العنوان والتعليمات قابلة للتحديد عند الإنشاء، والاختيارات ثابتة', async () => {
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
    assert.equal(res.body.data.title, 'عنوان مخصص');
    assert.equal(res.body.data.intro, 'تعليمات مخصصة');
    assert.deepEqual(res.body.data.choices.map((c) => c.score), [5, 4, 3, 2, 1]);
    assert.equal(res.body.data.questionCount, N, 'بدون عبارات يبدأ من القالب');
    await asAdmin(`/surveys/${res.body.data._id}`, { method: 'DELETE' });
  });

  test('مقياس بلا اختبار مرتبط يُنشأ', async () => {
    const res = await asAdmin('/surveys', { method: 'POST', body: {} });
    assert.equal(res.status, 201, res.body.message);
    assert.equal(res.body.data.exam, null);
    assert.equal(res.body.data.examTitle, '');
    await asAdmin(`/surveys/${res.body.data._id}`, { method: 'DELETE' });
  });

  test('اختبار غير موجود يرفض بـ404', async () => {
    for (const exam of [MISSING_ID, 'not-an-id']) {
      const res = await asAdmin('/surveys', { method: 'POST', body: { exam } });
      assert.equal(res.status, 404, exam);
    }
  });

  test('مقياس ثانٍ لنفس الاختبار مسموح', async () => {
    const res = await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: String(fixture.exam._id), title: 'مقياس ثانٍ لنفس الاختبار' },
    });
    assert.equal(res.status, 201, res.body.message);
    assert.notEqual(res.body.data.code, surveyCode);
    await asAdmin(`/surveys/${res.body.data._id}`, { method: 'DELETE' });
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

  test('نقل المقياس إلى اختبار له مقياس آخر، وفك الربط', async () => {
    const third = await makeFeedbackExam({ questionCount: 1, code: 'SVEXAM3' });
    const other = await asAdmin('/surveys', { method: 'POST', body: { exam: String(third.exam._id) } });
    assert.equal(other.status, 201, other.body.message);

    const moved = await asAdmin(`/surveys/${surveyId}`, { method: 'PUT', body: { exam: String(third.exam._id) } });
    assert.equal(moved.status, 200, moved.body.message);

    const unlinked = await asAdmin(`/surveys/${surveyId}`, { method: 'PUT', body: { exam: null } });
    assert.equal(unlinked.status, 200, unlinked.body.message);
    assert.equal(unlinked.body.data.exam, null);
    assert.equal(unlinked.body.data.questionCount, N, 'فك الربط لا يمس العبارات');

    const back = await asAdmin(`/surveys/${surveyId}`, { method: 'PUT', body: { exam: String(fixture.exam._id) } });
    assert.equal(back.status, 200, back.body.message);
    await asAdmin(`/surveys/${other.body.data._id}`, { method: 'DELETE' });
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
  test('الرابط المعطّل يرفض الإجابة، ومن أجاب يُخبَر بذلك', async () => {
    await asAdmin(`/surveys/${surveyId}/active`, { method: 'POST', body: { active: false } });
    const res = await request(`/survey/${surveyCode}/questions`, { token: otherToken });
    assert.equal(res.status, 403);
    const answered = await request(`/survey/${surveyCode}/questions`, { token: users.studentToken });
    assert.equal(answered.status, 200);
    assert.equal(answered.body.data.alreadyAnswered, true);
    assert.equal(answered.body.data.questions.length, 0, 'لا تُرسل العبارات لمن أجاب');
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

describe('مقاييس قبلية متعددة بعبارات مختلفة', () => {
  const tenItems = Array.from({ length: 10 }, (_, i) => `عبارة المقياس الأول ${i + 1}`);
  const twentyItems = Array.from({ length: 20 }, (_, i) => `عبارة المقياس الثاني ${i + 1}`);
  let first;
  let second;
  let third;

  before(async () => {
    const exam = await makeFeedbackExam({ questionCount: 1, code: 'MULTI1' });
    first = (await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: String(exam.exam._id), title: 'المقياس الأول', intro: 'تعليمات الأول', items: tenItems },
    })).body.data;
    second = (await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: String(exam.exam._id), title: 'المقياس الثاني', items: twentyItems.map((text) => ({ text })) },
    })).body.data;
    third = (await asAdmin('/surveys', {
      method: 'POST',
      body: { exam: null, title: 'مقياس بلا اختبار', items: ['أ', 'ب', 'ج'] },
    })).body.data;
  });

  test('كل مقياس أُنشئ بعنوانه وعدد عباراته ورابطه', async () => {
    assert.equal(first.title, 'المقياس الأول');
    assert.equal(first.intro, 'تعليمات الأول');
    assert.equal(first.questionCount, 10);
    assert.equal(second.questionCount, 20);
    assert.equal(third.questionCount, 3);
    assert.equal(third.exam, null);
    assert.equal(new Set([first.code, second.code, third.code]).size, 3, 'لكل مقياس رابطه');

    const list = (await asAdmin('/surveys')).body.data;
    const byId = Object.fromEntries(list.map((s) => [String(s._id), s]));
    assert.equal(byId[first._id].questionCount, 10);
    assert.equal(byId[second._id].questionCount, 20);
    assert.equal(byId[third._id].examTitle, '');
  });

  test('الطالب يرى عبارات كل رابط، والنتائج تُحسب لكل مقياس وحده', async () => {
    const answerAll = async (code, score) => {
      const pub = await request(`/survey/${code}/questions`, { token: users.studentToken });
      assert.equal(pub.status, 200, pub.body.message);
      const choice = pub.body.data.questions[0].choices.find((c) => c.score === score)._id;
      const res = await request(`/survey/${code}/submit`, {
        method: 'POST',
        token: users.studentToken,
        body: { answers: pub.body.data.questions.map((q) => ({ questionId: q._id, choiceId: choice })) },
      });
      assert.equal(res.status, 201, res.body.message);
      return pub.body.data;
    };
    const a = await answerAll(first.code, 5);
    assert.equal(a.title, 'المقياس الأول');
    assert.deepEqual(a.questions.map((q) => q.text), tenItems);
    const b = await answerAll(second.code, 2);
    assert.deepEqual(b.questions.map((q) => q.text), twentyItems);

    const ra = (await asAdmin(`/surveys/${first._id}/results`)).body.data;
    const rb = (await asAdmin(`/surveys/${second._id}/results`)).body.data;
    const rc = (await asAdmin(`/surveys/${third._id}/results`)).body.data;
    assert.equal(ra.responseCount, 1);
    assert.equal(ra.summary.itemCount, 10);
    assert.equal(ra.summary.finalResult, 5);
    assert.equal(rb.responseCount, 1);
    assert.equal(rb.summary.itemCount, 20);
    assert.equal(rb.summary.finalResult, 2);
    assert.equal(rc.responseCount, 0, 'مقياس لم يُجب عنه لا يأخذ نتائج غيره');
  });

  test('عبارات غير صالحة عند الإنشاء ترفض ولا يُنشأ شيء', async () => {
    const before = (await asAdmin('/surveys')).body.data.length;
    for (const body of [{ items: [] }, { items: ['أ', 'أ'] }, { title: '', items: ['أ'] }, { items: 'نص' }]) {
      const res = await asAdmin('/surveys', { method: 'POST', body });
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal((await asAdmin('/surveys')).body.data.length, before);
  });

  test('الطالب لا يُنشئ مقياسًا', async () => {
    const res = await request('/surveys', { method: 'POST', token: users.studentToken, body: { items: ['تلاعب'] } });
    assert.equal(res.status, 403);
  });

  test('الرابط القديم للمقياس العام لم يعد موجودًا', async () => {
    const res = await asAdmin('/surveys/pre-exam-scale');
    assert.ok([400, 404].includes(res.status), String(res.status));
    assert.equal((await asAdmin('/surveys/pre-exam-scale', { method: 'PUT', body: { title: 'ع', items: ['أ'] } })).status >= 400, true);
  });
});

describe('موعد المقياس وعدم الإعادة', () => {
  let sv;
  const HOUR = 3600 * 1000;
  const iso = (ms) => new Date(Date.now() + ms).toISOString();

  before(async () => {
    sv = (await asAdmin('/surveys', {
      method: 'POST',
      body: { title: 'مقياس بموعد', items: ['عبارة 1', 'عبارة 2'], startsAt: iso(HOUR), endsAt: iso(2 * HOUR) },
    })).body.data;
  });

  const answerAll = async (token) => {
    const pub = await request(`/survey/${sv.code}/questions`, { token });
    if (pub.status !== 200 || pub.body.data.alreadyAnswered) return pub;
    const choice = pub.body.data.questions[0].choices.find((c) => c.score === 4)._id;
    return request(`/survey/${sv.code}/submit`, {
      method: 'POST',
      token,
      body: { answers: pub.body.data.questions.map((q) => ({ questionId: q._id, choiceId: choice })) },
    });
  };

  test('يُحفظ الموعد عند الإنشاء، وموعد نهاية قبل البداية يرفض', async () => {
    assert.ok(sv.startsAt && sv.endsAt);
    const bad = await asAdmin('/surveys', {
      method: 'POST',
      body: { items: ['أ'], startsAt: iso(2 * HOUR), endsAt: iso(HOUR) },
    });
    assert.equal(bad.status, 400);
    const badEdit = await asAdmin(`/surveys/${sv._id}`, { method: 'PUT', body: { endsAt: iso(-HOUR) } });
    assert.equal(badEdit.status, 400, 'النهاية قبل البداية المحفوظة');
  });

  test('قبل البداية: الصفحة تقول متى يبدأ، والعبارات والتسليم مرفوضان', async () => {
    const meta = await request(`/survey/${sv.code}`);
    assert.equal(meta.body.data.available, false);
    assert.equal(meta.body.data.unavailableReason, 'notStarted');
    assert.match(meta.body.data.unavailableMessage, /لم يبدأ/);
    assert.equal((await request(`/survey/${sv.code}/questions`, { token: otherToken })).status, 403);
    const submit = await request(`/survey/${sv.code}/submit`, { method: 'POST', token: otherToken, body: { answers: [] } });
    assert.equal(submit.status, 403);
  });

  test('داخل الموعد: يجيب الطالب مرة واحدة فقط', async () => {
    const open = await asAdmin(`/surveys/${sv._id}`, { method: 'PUT', body: { startsAt: iso(-HOUR) } });
    assert.equal(open.status, 200, open.body.message);
    assert.equal(open.body.data.startsAt !== null, true);

    const first = await answerAll(otherToken);
    assert.equal(first.status, 201, first.body.message);

    const meta = await request(`/survey/${sv.code}`, { token: otherToken });
    assert.ok(meta.body.data.myResponse, 'الصفحة تعرف أنه أجاب');
    assert.equal((await request(`/survey/${sv.code}`)).body.data.myResponse, null, 'الزائر لا يرى ذلك');

    const again = await request(`/survey/${sv.code}/questions`, { token: otherToken });
    assert.equal(again.body.data.alreadyAnswered, true);
    const pub = await request(`/survey/${sv.code}/questions`, { token: users.studentToken });
    const choice = pub.body.data.questions[0].choices[0]._id;
    const body = { answers: pub.body.data.questions.map((q) => ({ questionId: q._id, choiceId: choice })) };
    const resubmit = await request(`/survey/${sv.code}/submit`, { method: 'POST', token: otherToken, body });
    assert.equal(resubmit.status, 409);
  });

  test('تسليمان متزامنان من طالب واحد يُسجَّل أحدهما فقط', async () => {
    const pub = await request(`/survey/${sv.code}/questions`, { token: users.studentToken });
    const choice = pub.body.data.questions[0].choices[0]._id;
    const body = { answers: pub.body.data.questions.map((q) => ({ questionId: q._id, choiceId: choice })) };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => request(`/survey/${sv.code}/submit`, { method: 'POST', token: users.studentToken, body }))
    );
    assert.equal(results.filter((r) => r.status === 201).length, 1, results.map((r) => r.status).join(','));
    assert.ok(results.every((r) => r.status === 201 || r.status === 409));
    assert.equal(await SurveyResponse.countDocuments({ survey: sv._id, user: users.student._id }), 1);
  });

  test('النتائج تعرض درجة كل طالب في كل عبارة ونتيجة كل عبارة', async () => {
    const res = (await asAdmin(`/surveys/${sv._id}/results`)).body.data;
    assert.deepEqual(res.questions.map((q) => q.text), ['عبارة 1', 'عبارة 2']);
    const qid = String(res.questions[0]._id);
    assert.equal(res.results.length, 2);
    res.results.forEach((r) => assert.ok(r.answers[qid] !== undefined));
    const stat = res.itemStats[0];
    assert.equal(stat.answered, 2);
    assert.equal(stat.counts['4'], 1);
    assert.equal(stat.counts['5'], 1);
    assert.equal(stat.average, 4.5);
  });

  test('بعد النهاية: الصفحة تقول إنه انتهى، والتسليم مرفوض', async () => {
    const ended = await asAdmin(`/surveys/${sv._id}`, { method: 'PUT', body: { startsAt: iso(-2 * HOUR), endsAt: iso(-HOUR) } });
    assert.equal(ended.status, 200, ended.body.message);
    const meta = await request(`/survey/${sv.code}`);
    assert.equal(meta.body.data.unavailableReason, 'ended');
    assert.match(meta.body.data.unavailableMessage, /انتهى/);
    const list = (await asAdmin('/surveys')).body.data.find((x) => String(x._id) === String(sv._id));
    assert.equal(list.reason, 'ended');

    const clear = await asAdmin(`/surveys/${sv._id}`, { method: 'PUT', body: { startsAt: null, endsAt: null } });
    assert.equal(clear.status, 200);
    assert.equal(clear.body.data.startsAt, null);
    assert.equal((await request(`/survey/${sv.code}`)).body.data.available, true, 'بلا موعد يعود متاحًا');
  });
});

describe('نسخ مقياس موجود', () => {
  test('النسخة تحمل العنوان والعبارات والاختبار المرتبط، وتبدأ معطلة وبلا موعد ولا إجابات', async () => {
    const source = (await asAdmin('/surveys', {
      method: 'POST',
      body: {
        exam: String(fixture.exam._id),
        title: 'مقياس للنسخ',
        intro: 'تعليمات',
        items: [{ text: 'عبارة 1' }, { text: 'عبارة 2' }, { text: 'عبارة 3' }],
        startsAt: new Date(Date.now() - 3600e3).toISOString(),
      },
    })).body.data;

    const res = await asAdmin(`/surveys/${source._id}/duplicate`, { method: 'POST' });
    assert.equal(res.status, 201, res.body.message);
    const copy = res.body.data;
    assert.notEqual(copy.code, source.code);
    assert.equal(copy.title, 'مقياس للنسخ (نسخة)');
    assert.equal(copy.intro, 'تعليمات');
    assert.equal(String(copy.exam), String(fixture.exam._id));
    assert.equal(copy.isActive, false);
    assert.equal(copy.startsAt, null);
    assert.equal(copy.questionCount, 3);

    const full = (await asAdmin(`/surveys/${copy._id}`)).body.data;
    assert.deepEqual(full.questions.map((q) => q.text), ['عبارة 1', 'عبارة 2', 'عبارة 3']);
    const results = (await asAdmin(`/surveys/${copy._id}/results`)).body.data;
    assert.equal(results.responseCount, 0);

    // النسخة المعطلة لا تُجاب حتى تُفعّل
    const closed = await request(`/survey/${copy.code}/questions`, { token: otherToken });
    assert.equal(closed.status, 403);
    await asAdmin(`/surveys/${copy._id}/active`, { method: 'POST', body: { active: true } });
    const open = await request(`/survey/${copy.code}/questions`, { token: otherToken });
    assert.equal(open.status, 200);
    assert.equal(open.body.data.questions.length, 3);
  });

  test('نسخ مقياس غير موجود يعيد 404', async () => {
    const res = await asAdmin(`/surveys/${MISSING_ID}/duplicate`, { method: 'POST' });
    assert.equal(res.status, 404);
  });
});
