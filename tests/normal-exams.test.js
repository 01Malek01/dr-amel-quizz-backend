const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');

const { boot, shutdown, client, makeUsers, MISSING_ID } = require('./helpers');

let request;
let users;
let examId;
let examCode;
let questionIds = [];
let options = [];

before(async () => {
  request = client(await boot('dq_test_normal_exams'));
  users = await makeUsers();
});

after(shutdown);

const asAdmin = (path, opts = {}) => request(path, { ...opts, token: users.adminToken });

describe('إدارة الاختبارات العادية', () => {
  test('إنشاء اختبار عادي', async () => {
    const res = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'اختبار عادي للفحص', totalGrade: 100 },
    });
    assert.equal(res.status, 201, res.body.message);
    examId = res.body.data._id;
    examCode = res.body.data.code;
    assert.ok(examCode);
  });

  test('درجة كلية غير صالحة ترفض بـ400', async () => {
    for (const totalGrade of [0, -5, 'abc', undefined, null]) {
      const res = await asAdmin('/normal-exams', {
        method: 'POST',
        body: { title: 'درجة سيئة', totalGrade },
      });
      assert.equal(res.status, 400, `totalGrade=${totalGrade} -> ${res.status}`);
    }
  });

  test('عنوان مفقود يرفض بـ400', async () => {
    const res = await asAdmin('/normal-exams', { method: 'POST', body: { totalGrade: 50 } });
    assert.equal(res.status, 400);
  });

  test('حفظ الأسئلة', async () => {
    const res = await asAdmin(`/normal-exams/${examId}/questions`, {
      method: 'PUT',
      body: {
        questions: [
          {
            _id: null,
            text: 'سؤال عادي أول',
            options: [
              { text: 'صحيحة', isCorrect: true },
              { text: 'خاطئة', isCorrect: false },
            ],
          },
          {
            _id: null,
            text: 'سؤال عادي ثانٍ',
            options: [
              { text: 'صحيحة', isCorrect: true },
              { text: 'خاطئة', isCorrect: false },
            ],
          },
        ],
      },
    });
    assert.equal(res.status, 200, res.body.message);
    questionIds = res.body.data.map((q) => String(q._id));
    options = res.body.data.map((q) => q.options);
  });

  test('سؤال بلا إجابة صحيحة يرفض', async () => {
    const res = await asAdmin(`/normal-exams/${examId}/questions`, {
      method: 'PUT',
      body: {
        questions: [
          {
            _id: null,
            text: 'بلا صحيحة',
            options: [
              { text: 'أ', isCorrect: false },
              { text: 'ب', isCorrect: false },
            ],
          },
        ],
      },
    });
    assert.ok(res.status >= 400 && res.status < 500, `-> ${res.status} ${res.body.message}`);
  });

  test('تفعيل الاختبار', async () => {
    const res = await asAdmin(`/normal-exams/${examId}/active`, {
      method: 'POST',
      body: { active: true },
    });
    assert.equal(res.status, 200, res.body.message);
  });
});

describe('أداء الطالب للاختبار العادي', () => {
  test('بيانات الاختبار متاحة بدون تسجيل دخول', async () => {
    const res = await request(`/normal-exam/${examCode}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.available, true);
  });

  test('رمز غير موجود يعيد 404', async () => {
    assert.equal((await request('/normal-exam/NOPE9999')).status, 404);
  });

  test('الأسئلة تحتاج تسجيل دخول', async () => {
    assert.equal((await request(`/normal-exam/${examCode}/questions`)).status, 401);
  });

  test('الأسئلة لا تكشف الإجابة الصحيحة', async () => {
    const res = await request(`/normal-exam/${examCode}/questions`, { token: users.studentToken });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(JSON.stringify(res.body.data.questions).includes('isCorrect'), false);
  });

  test('تسليم صحيح يحسب الدرجة', async () => {
    const answers = questionIds.map((qid, i) => ({
      questionId: qid,
      optionId: String(options[i].find((o) => o.isCorrect || o.text === 'صحيحة')._id),
    }));
    const res = await request(`/normal-exam/${examCode}/submit`, {
      method: 'POST',
      token: users.studentToken,
      body: { answers, totalTimeSeconds: 60 },
    });
    assert.equal(res.status, 201, res.body.message);
    assert.equal(res.body.data.correctCount, 2);
    assert.equal(res.body.data.grade, 100);
  });

  test('لا يمكن التسليم مرتين', async () => {
    const res = await request(`/normal-exam/${examCode}/submit`, {
      method: 'POST',
      token: users.studentToken,
      body: { answers: [], totalTimeSeconds: 10 },
    });
    assert.ok(res.status >= 400 && res.status < 500, `-> ${res.status} ${res.body.message}`);
  });

  test('تسليم بأشكال بيانات غير متوقعة لا يسبب 500', async () => {
    const login = await asAdmin('/users', {
      method: 'POST',
      body: { name: 'طالب ثالث', username: 'stu3', password: 'pass1234', role: 'student' },
    });
    assert.equal(login.status, 201, login.body.message);
    const tok = (
      await request('/auth/login', {
        method: 'POST',
        body: { identifier: 'stu3', password: 'pass1234' },
      })
    ).body.token;

    for (const body of [
      {},
      { answers: 'nope' },
      { answers: [{ questionId: 'bad', optionId: 'bad' }] },
      { answers: [{ questionId: MISSING_ID, optionId: MISSING_ID }] },
      { answers: [{}] },
      { answers: [{ questionId: questionIds[0] }] },
      { answers: null, totalTimeSeconds: 'x' },
    ]) {
      const res = await request(`/normal-exam/${examCode}/submit`, {
        method: 'POST',
        token: tok,
        body,
      });
      assert.ok(res.status < 500, `${JSON.stringify(body)} -> ${res.status} ${res.body.message}`);
    }
  });

  test('نتائج الاختبار للمسؤول', async () => {
    const res = await asAdmin(`/normal-exams/${examId}/results`);
    assert.equal(res.status, 200, res.body.message);
    assert.ok(Array.isArray(res.body.data.results || res.body.data));
  });
});

describe('نافذة التوقيت', () => {
  test('اختبار لم يبدأ بعد غير متاح', async () => {
    const future = new Date(Date.now() + 86400000).toISOString();
    const later = new Date(Date.now() + 172800000).toISOString();
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'مجدول', totalGrade: 20, startsAt: future, endsAt: later },
    });
    assert.equal(created.status, 201, created.body.message);
    await asAdmin(`/normal-exams/${created.body.data._id}/active`, {
      method: 'POST',
      body: { active: true },
    });

    const meta = await request(`/normal-exam/${created.body.data.code}`);
    assert.equal(meta.status, 200);
    assert.equal(meta.body.data.available, false, 'لا يجب أن يكون متاحًا قبل موعده');

    const submit = await request(`/normal-exam/${created.body.data.code}/submit`, {
      method: 'POST',
      token: users.studentToken,
      body: { answers: [] },
    });
    assert.ok(submit.status >= 400 && submit.status < 500, `-> ${submit.status}`);
  });

  test('اختبار انتهى وقته غير متاح', async () => {
    const past = new Date(Date.now() - 172800000).toISOString();
    const ended = new Date(Date.now() - 86400000).toISOString();
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'منتهٍ', totalGrade: 20, startsAt: past, endsAt: ended },
    });
    await asAdmin(`/normal-exams/${created.body.data._id}/active`, {
      method: 'POST',
      body: { active: true },
    });

    const meta = await request(`/normal-exam/${created.body.data.code}`);
    assert.equal(meta.body.data.available, false, 'لا يجب أن يكون متاحًا بعد انتهائه');
  });

  test('اختبار غير مفعّل غير متاح', async () => {
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'معطّل', totalGrade: 20 },
    });
    const meta = await request(`/normal-exam/${created.body.data.code}`);
    assert.equal(meta.body.data.available, false);
  });
});

describe('حفظ الإعدادات والتفعيل مع المواعيد', () => {
  const hours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

  test('حفظ إعدادات اختبار موجود ينجح', async () => {
    const res = await asAdmin(`/normal-exams/${examId}`, {
      method: 'PUT',
      body: { title: 'اختبار عادي معدّل', totalGrade: 50 },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.data.title, 'اختبار عادي معدّل');
    assert.equal(res.body.data.totalGrade, 50);
  });

  test('الاختبار بلا مواعيد يبقى مفعّلًا بعد الحفظ', async () => {
    const res = await asAdmin(`/normal-exams/${examId}`, {
      method: 'PUT',
      body: { title: 'اختبار عادي معدّل', startsAt: null, endsAt: null },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.data.isActive, true);
  });

  test('إنشاء بوقت نهاية قبل البداية يرفض بـ400', async () => {
    const res = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'مواعيد معكوسة', totalGrade: 20, startsAt: hours(48), endsAt: hours(24) },
    });
    assert.equal(res.status, 400);
  });

  test('إنشاء بتاريخ غير صالح يرفض بـ400', async () => {
    const res = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'تاريخ غير صالح', totalGrade: 20, startsAt: 'ليس تاريخًا' },
    });
    assert.equal(res.status, 400);
  });

  test('الحفظ بوقت نهاية يساوي البداية يرفض بـ400', async () => {
    const same = hours(5);
    const res = await asAdmin(`/normal-exams/${examId}`, {
      method: 'PUT',
      body: { startsAt: same, endsAt: same },
    });
    assert.equal(res.status, 400);
  });

  test('تفعيل اختبار انتهى وقته يرفض برسالة ولا يتفعّل', async () => {
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'انتهى وقته', totalGrade: 20, startsAt: hours(-48), endsAt: hours(-24) },
    });
    assert.equal(created.status, 201, created.body.message);

    const res = await asAdmin(`/normal-exams/${created.body.data._id}/active`, {
      method: 'POST',
      body: { active: true },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /انتهى وقت نهايته/);

    const after = await asAdmin(`/normal-exams/${created.body.data._id}`);
    assert.equal(after.body.data.isActive, false);
  });

  test('تفعيل اختبار لم يحن وقت بدايته يرفض برسالة', async () => {
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'لم يبدأ', totalGrade: 20, startsAt: hours(24), endsAt: hours(48) },
    });
    assert.equal(created.status, 201, created.body.message);

    const res = await asAdmin(`/normal-exams/${created.body.data._id}/active`, {
      method: 'POST',
      body: { active: true },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /تلقائيًا عند وقت بدايته/);
  });

  test('إيقاف أي اختبار مسموح دائمًا', async () => {
    const res = await asAdmin(`/normal-exams/${examId}/active`, {
      method: 'POST',
      body: { active: false },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.data.isActive, false);
  });
});

describe('تخطي الأسئلة', () => {
  let skipExam;
  let skipCode;
  let skipQuestions;

  const newStudent = async (username) => {
    const created = await asAdmin('/users', {
      method: 'POST',
      body: { name: `طالب ${username}`, username, password: 'pass1234', role: 'student' },
    });
    assert.equal(created.status, 201, created.body.message);
    const login = await request('/auth/login', {
      method: 'POST',
      body: { identifier: username, password: 'pass1234' },
    });
    return login.body.token;
  };

  before(async () => {
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'اختبار يسمح بالتخطي', totalGrade: 100, allowSkip: true },
    });
    assert.equal(created.status, 201, created.body.message);
    skipExam = created.body.data._id;
    skipCode = created.body.data.code;
    assert.equal(created.body.data.allowSkip, true, 'الخيار محفوظ عند الإنشاء');

    const saved = await asAdmin(`/normal-exams/${skipExam}/questions`, {
      method: 'PUT',
      body: {
        questions: [1, 2].map((n) => ({
          _id: null,
          text: `سؤال التخطي ${n}`,
          options: [
            { text: 'صحيحة', isCorrect: true },
            { text: 'خاطئة', isCorrect: false },
          ],
        })),
      },
    });
    skipQuestions = saved.body.data;
    await asAdmin(`/normal-exams/${skipExam}/active`, { method: 'POST', body: { active: true } });
  });

  test('الطالب يرى أن التخطي مسموح', async () => {
    const meta = await request(`/normal-exam/${skipCode}`);
    assert.equal(meta.body.data.allowSkip, true);
  });

  test('التسليم مع سؤال متروك يُقبل ويُحسب خطأ', async () => {
    const token = await newStudent('skipstu1');
    const q = skipQuestions[0];
    const res = await request(`/normal-exam/${skipCode}/submit`, {
      method: 'POST',
      token,
      body: {
        answers: [{ questionId: String(q._id), optionId: String(q.options.find((o) => o.isCorrect)._id) }],
      },
    });
    assert.equal(res.status, 201, res.body.message);
    assert.equal(res.body.data.correctCount, 1);
    assert.equal(res.body.data.skippedCount, 1);
    assert.equal(res.body.data.questionCount, 2);
    assert.equal(res.body.data.grade, 50);
  });

  test('التسليم بلا أي إجابة يُقبل بدرجة صفر', async () => {
    const token = await newStudent('skipstu2');
    const res = await request(`/normal-exam/${skipCode}/submit`, {
      method: 'POST',
      token,
      body: { answers: [] },
    });
    assert.equal(res.status, 201, res.body.message);
    assert.equal(res.body.data.skippedCount, 2);
    assert.equal(res.body.data.grade, 0);
  });

  test('إجابة بخيار غير موجود ترفض وإن كان التخطي مسموحًا', async () => {
    const token = await newStudent('skipstu3');
    const res = await request(`/normal-exam/${skipCode}/submit`, {
      method: 'POST',
      token,
      body: {
        answers: [{ questionId: String(skipQuestions[0]._id), optionId: String(MISSING_ID) }],
      },
    });
    assert.equal(res.status, 400);
  });

  test('إلغاء التخطي يعيد إلزام الإجابة عن كل الأسئلة', async () => {
    const off = await asAdmin(`/normal-exams/${skipExam}`, {
      method: 'PUT',
      body: { allowSkip: false },
    });
    assert.equal(off.body.data.allowSkip, false);

    const token = await newStudent('skipstu4');
    const q = skipQuestions[0];
    const res = await request(`/normal-exam/${skipCode}/submit`, {
      method: 'POST',
      token,
      body: {
        answers: [{ questionId: String(q._id), optionId: String(q.options.find((o) => o.isCorrect)._id) }],
      },
    });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /جميع الأسئلة/);
  });

  test('النتائج تُظهر عدد الأسئلة المتروكة', async () => {
    const res = await asAdmin(`/normal-exams/${skipExam}/results`);
    assert.equal(res.status, 200, res.body.message);
    const rows = res.body.data.results;
    assert.ok(rows.some((r) => r.skippedCount === 1), 'صف بسؤال متروك واحد');
    assert.ok(rows.some((r) => r.skippedCount === 2), 'صف بسؤالين متروكين');
  });
});

describe('حذف نتيجة طالب في الاختبار التحصيلي', () => {
  let delExam;
  let delCode;
  let delQuestions;
  let token;

  before(async () => {
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'اختبار حذف النتيجة', totalGrade: 10 },
    });
    delExam = created.body.data._id;
    delCode = created.body.data.code;
    const saved = await asAdmin(`/normal-exams/${delExam}/questions`, {
      method: 'PUT',
      body: {
        questions: [1, 2].map((n) => ({
          _id: null,
          text: `سؤال ${n}`,
          options: [
            { text: 'صحيحة', isCorrect: true },
            { text: 'خاطئة', isCorrect: false },
          ],
        })),
      },
    });
    delQuestions = saved.body.data;
    await asAdmin(`/normal-exams/${delExam}/active`, { method: 'POST', body: { active: true } });

    await asAdmin('/users', {
      method: 'POST',
      body: { name: 'طالب الحذف', nationalId: '77778888', password: 'pass1234', role: 'student' },
    });
    token = (
      await request('/auth/login', {
        method: 'POST',
        body: { identifier: '77778888', password: 'pass1234' },
      })
    ).body.token;
  });

  const submit = () =>
    request(`/normal-exam/${delCode}/submit`, {
      method: 'POST',
      token,
      body: {
        answers: [
          { questionId: String(delQuestions[0]._id), optionId: String(delQuestions[0].options.find((o) => o.isCorrect)._id) },
          { questionId: String(delQuestions[1]._id), optionId: String(delQuestions[1].options.find((o) => !o.isCorrect)._id) },
        ],
      },
    });

  test('النتائج تحمل الرقم الوطني وإجابة كل سؤال', async () => {
    assert.equal((await submit()).status, 201);
    const res = await asAdmin(`/normal-exams/${delExam}/results`);
    assert.equal(res.body.data.questions.length, 2);
    const row = res.body.data.results[0];
    assert.equal(row.nationalId, '77778888');
    assert.deepEqual(row.answers, [
      { status: 'correct', choice: 'أ' },
      { status: 'wrong', choice: 'ب' },
    ]);
  });

  test('قبل الحذف: الإعادة ممنوعة خلال المهلة', async () => {
    assert.equal((await submit()).status, 409);
  });

  test('نتيجة من اختبار آخر لا تُحذف من هنا', async () => {
    const row = (await asAdmin(`/normal-exams/${delExam}/results`)).body.data.results[0];
    const res = await asAdmin(`/normal-exams/${examId}/results/${row._id}`, { method: 'DELETE' });
    assert.equal(res.status, 404);
  });

  test('بعد الحذف: النتيجة اختفت والطالب يعيد فورًا', async () => {
    const row = (await asAdmin(`/normal-exams/${delExam}/results`)).body.data.results[0];
    const res = await asAdmin(`/normal-exams/${delExam}/results/${row._id}`, { method: 'DELETE' });
    assert.equal(res.status, 200, res.body.message);

    const after = await asAdmin(`/normal-exams/${delExam}/results`);
    assert.equal(after.body.data.results.length, 0);

    assert.equal((await submit()).status, 201, 'المهلة سقطت مع حذف النتيجة');
  });
});

describe('محاولة واحدة فقط في الاختبار التحصيلي', () => {
  const NormalExamResult = require('../src/models/NormalExamResult');
  let oneExam;
  let oneCode;
  let oneQuestions;

  const student = async (nationalId) => {
    await asAdmin('/users', {
      method: 'POST',
      body: { name: `طالب ${nationalId}`, nationalId, password: 'pass1234', role: 'student' },
    });
    return (
      await request('/auth/login', { method: 'POST', body: { identifier: nationalId, password: 'pass1234' } })
    ).body.token;
  };

  const answersOf = () =>
    oneQuestions.map((q) => ({
      questionId: String(q._id),
      optionId: String(q.options.find((o) => o.isCorrect)._id),
    }));

  before(async () => {
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'اختبار بمحاولة واحدة', totalGrade: 10 },
    });
    oneExam = created.body.data._id;
    oneCode = created.body.data.code;
    oneQuestions = (
      await asAdmin(`/normal-exams/${oneExam}/questions`, {
        method: 'PUT',
        body: {
          questions: [
            {
              _id: null,
              text: 'سؤال',
              options: [
                { text: 'صحيحة', isCorrect: true },
                { text: 'خاطئة', isCorrect: false },
              ],
            },
          ],
        },
      })
    ).body.data;
    await asAdmin(`/normal-exams/${oneExam}/active`, { method: 'POST', body: { active: true } });
  });

  test('لا إعادة حتى بعد مرور أيام على المحاولة الأولى', async () => {
    const token = await student('61000001');
    const first = await request(`/normal-exam/${oneCode}/submit`, {
      method: 'POST',
      token,
      body: { answers: answersOf() },
    });
    assert.equal(first.status, 201, first.body.message);

    // كأن المحاولة كانت قبل أسبوع: كانت القاعدة القديمة تسمح بالإعادة بعد يومين
    await NormalExamResult.updateOne(
      { _id: first.body.data.resultId },
      { submittedAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }
    );

    const questions = await request(`/normal-exam/${oneCode}/questions`, { token });
    assert.equal(questions.status, 409, 'يُرفض قبل أن يرى الأسئلة');
    assert.match(questions.body.message, /لا يمكن إعادته/);

    const again = await request(`/normal-exam/${oneCode}/submit`, {
      method: 'POST',
      token,
      body: { answers: answersOf() },
    });
    assert.equal(again.status, 409);
  });

  test('تسليمان في اللحظة نفسها لا يحفظان إلا نتيجة واحدة', async () => {
    const token = await student('61000002');
    const send = () =>
      request(`/normal-exam/${oneCode}/submit`, { method: 'POST', token, body: { answers: answersOf() } });
    const statuses = (await Promise.all([send(), send(), send()])).map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409]);

    const results = await asAdmin(`/normal-exams/${oneExam}/results`);
    const mine = results.body.data.results.filter((r) => r.nationalId === '61000002');
    assert.equal(mine.length, 1);
  });

  test('حذف النتيجة من صفحة النتائج هو الطريق الوحيد للإعادة', async () => {
    const token = await request('/auth/login', {
      method: 'POST',
      body: { identifier: '61000001', password: 'pass1234' },
    }).then((r) => r.body.token);
    const row = (await asAdmin(`/normal-exams/${oneExam}/results`)).body.data.results.find(
      (r) => r.nationalId === '61000001'
    );
    assert.equal((await asAdmin(`/normal-exams/${oneExam}/results/${row._id}`, { method: 'DELETE' })).status, 200);

    assert.equal((await request(`/normal-exam/${oneCode}/questions`, { token })).status, 200);
  });
});

describe('صفحة الاختبار لا تعرض زر البدء لمن أدّاه', () => {
  test('بيانات الاختبار تحمل نتيجة الطالب إن أدّاه، ولا تحملها لزائر', async () => {
    const created = await asAdmin('/normal-exams', { method: 'POST', body: { title: 'اختبار النتيجة', totalGrade: 10 } });
    const code = created.body.data.code;
    const qs = (
      await asAdmin(`/normal-exams/${created.body.data._id}/questions`, {
        method: 'PUT',
        body: { questions: [{ _id: null, text: 'س', options: [{ text: 'صحيحة', isCorrect: true }, { text: 'خاطئة', isCorrect: false }] }] },
      })
    ).body.data;
    await asAdmin(`/normal-exams/${created.body.data._id}/active`, { method: 'POST', body: { active: true } });

    await asAdmin('/users', { method: 'POST', body: { name: 'طالب النتيجة', nationalId: '62000001', password: 'pass1234', role: 'student' } });
    const token = (await request('/auth/login', { method: 'POST', body: { identifier: '62000001', password: 'pass1234' } })).body.token;

    assert.equal((await request(`/normal-exam/${code}`, { token })).body.data.myResult, null, 'لم يؤدّه بعد');

    await request(`/normal-exam/${code}/submit`, {
      method: 'POST',
      token,
      body: { answers: [{ questionId: String(qs[0]._id), optionId: String(qs[0].options[0]._id) }] },
    });

    const meta = await request(`/normal-exam/${code}`, { token });
    assert.equal(meta.status, 200);
    assert.equal(meta.body.data.myResult.grade, 10);
    assert.equal(meta.body.data.myResult.percentage, 100);
    assert.equal((await request(`/normal-exam/${code}`)).body.data.myResult, null, 'زائر بلا تسجيل دخول');
  });
});

describe('إخفاء نتيجة الاختبار التحصيلي عن الطالب', () => {
  test('عند الإخفاء: لا درجة في رد التسليم ولا في صفحة الاختبار، والمسؤول يراها', async () => {
    const created = await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'اختبار بنتيجة مخفية', totalGrade: 10, showResult: false },
    });
    assert.equal(created.body.data.showResult, false);
    const examIdHidden = created.body.data._id;
    const code = created.body.data.code;
    const qs = (
      await asAdmin(`/normal-exams/${examIdHidden}/questions`, {
        method: 'PUT',
        body: { questions: [{ _id: null, text: 'س', options: [{ text: 'صحيحة', isCorrect: true }, { text: 'خاطئة', isCorrect: false }] }] },
      })
    ).body.data;
    await asAdmin(`/normal-exams/${examIdHidden}/active`, { method: 'POST', body: { active: true } });

    await asAdmin('/users', { method: 'POST', body: { name: 'طالب النتيجة المخفية', nationalId: '63000001', password: 'pass1234', role: 'student' } });
    const token = (await request('/auth/login', { method: 'POST', body: { identifier: '63000001', password: 'pass1234' } })).body.token;

    const submitted = await request(`/normal-exam/${code}/submit`, {
      method: 'POST',
      token,
      body: { answers: [{ questionId: String(qs[0]._id), optionId: String(qs[0].options[0]._id) }] },
    });
    assert.equal(submitted.status, 201, submitted.body.message);
    assert.equal(submitted.body.data.hidden, true);
    for (const field of ['grade', 'percentage', 'correctCount', 'totalGrade']) {
      assert.equal(submitted.body.data[field], undefined, `${field} لا يصل إلى الطالب`);
    }

    const meta = await request(`/normal-exam/${code}`, { token });
    assert.equal(meta.body.data.myResult.hidden, true);
    assert.equal(meta.body.data.myResult.grade, undefined);

    const admin = await asAdmin(`/normal-exams/${examIdHidden}/results`);
    assert.equal(admin.body.data.results[0].grade, 10, 'المسؤول يرى الدرجة');

    // إظهارها لاحقًا يكشفها للطالب
    await asAdmin(`/normal-exams/${examIdHidden}`, { method: 'PUT', body: { showResult: true } });
    const shown = await request(`/normal-exam/${code}`, { token });
    assert.equal(shown.body.data.myResult.grade, 10);
  });
});

describe('نسخ اختبار موجود', () => {
  test('النسخة تحمل الإعدادات والأسئلة، وتبدأ معطلة وبلا مواعيد ولا نتائج وبرابط جديد', async () => {
    const source = (await asAdmin('/normal-exams', {
      method: 'POST',
      body: { title: 'اختبار للنسخ', description: 'وصف', totalGrade: 40, allowSkip: true, showResult: false },
    })).body.data;
    await asAdmin(`/normal-exams/${source._id}/questions`, {
      method: 'PUT',
      body: {
        questions: [
          { _id: null, text: 'س1', options: [{ text: 'أ', isCorrect: false }, { text: 'ب', isCorrect: true }] },
          { _id: null, text: 'س2', options: [{ text: 'ج', isCorrect: true }, { text: 'د', isCorrect: false }] },
        ],
      },
    });
    await asAdmin(`/normal-exams/${source._id}/active`, { method: 'POST', body: { active: true } });

    const res = await asAdmin(`/normal-exams/${source._id}/duplicate`, { method: 'POST' });
    assert.equal(res.status, 201, res.body.message);
    const copy = res.body.data;
    assert.notEqual(copy._id, source._id);
    assert.notEqual(copy.code, source.code);
    assert.equal(copy.title, 'اختبار للنسخ (نسخة)');
    assert.equal(copy.description, 'وصف');
    assert.equal(copy.totalGrade, 40);
    assert.equal(copy.allowSkip, true);
    assert.equal(copy.showResult, false);
    assert.equal(copy.isActive, false);
    assert.equal(copy.startsAt, null);

    const full = (await asAdmin(`/normal-exams/${copy._id}`)).body.data;
    assert.equal(full.resultCount, 0);
    assert.deepEqual(full.questions.map((q) => q.text), ['س1', 'س2']);
    assert.deepEqual(full.questions[0].options.map((o) => [o.text, o.isCorrect]), [['أ', false], ['ب', true]]);

    // تعديل النسخة لا يمس الأصل
    await asAdmin(`/normal-exams/${copy._id}/questions`, {
      method: 'PUT',
      body: { questions: [{ _id: null, text: 'سؤال النسخة', options: [{ text: 'x', isCorrect: true }, { text: 'y' }] }] },
    });
    const original = (await asAdmin(`/normal-exams/${source._id}`)).body.data;
    assert.equal(original.questionCount, 2);
    assert.equal(original.isActive, true);

    // ثم تُفعّل النسخة كأي اختبار
    const activated = await asAdmin(`/normal-exams/${copy._id}/active`, { method: 'POST', body: { active: true } });
    assert.equal(activated.body.data.effectiveActive, true);
  });

  test('نسخ اختبار غير موجود يعيد 404', async () => {
    const res = await asAdmin(`/normal-exams/${MISSING_ID}/duplicate`, { method: 'POST' });
    assert.equal(res.status, 404);
  });
});
