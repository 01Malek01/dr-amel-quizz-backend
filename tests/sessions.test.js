const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const { boot, shutdown, client, makeUsers } = require('./helpers');

let request;
let users;

const DAY = 24 * 60 * 60;
const secondsLeft = (token) => jwt.decode(token).exp - Math.floor(Date.now() / 1000);

// توكن صالح صدر قبل أيام، كأن الطالب سجّل دخوله آنذاك
const agedToken = (user, daysAgo) =>
  jwt.sign(
    { id: user._id, role: user.role, iat: Math.floor(Date.now() / 1000) - daysAgo * DAY },
    process.env.JWT_SECRET,
    { expiresIn: '180d' }
  );

before(async () => {
  request = client(await boot('dq_test_sessions'));
  users = await makeUsers();
});

after(shutdown);

describe('مدة الجلسة', () => {
  test('جلسة الطالب طويلة', async () => {
    const res = await request('/auth/login', {
      method: 'POST',
      body: { identifier: 'teststudent', password: 'pass1234' },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.ok(secondsLeft(res.body.token) > 170 * DAY, 'نحو 180 يومًا');
  });

  test('جلسة المسؤول أقصر', async () => {
    const res = await request('/auth/login', {
      method: 'POST',
      body: { identifier: 'testadmin', password: 'pass1234' },
    });
    assert.equal(res.status, 200, res.body.message);
    assert.ok(secondsLeft(res.body.token) <= 7 * DAY, 'سبعة أيام');
  });
});

describe('تجديد الجلسة مع الاستخدام', () => {
  test('توكن صدر قبل يومين يُجدَّد في الرد بتوكن صالح أحدث', async () => {
    const old = agedToken(users.student, 2);
    const res = await request('/auth/me', { token: old });
    assert.equal(res.status, 200, res.body.message);

    const fresh = res.headers.get('x-session-token');
    assert.ok(fresh, 'ترويسة التجديد موجودة');
    assert.ok(jwt.decode(fresh).iat > jwt.decode(old).iat);
    assert.ok(secondsLeft(fresh) > 170 * DAY);

    const withFresh = await request('/auth/me', { token: fresh });
    assert.equal(withFresh.status, 200, 'التوكن الجديد يعمل');
  });

  test('توكن حديث لا يُجدَّد في كل طلب', async () => {
    const res = await request('/auth/me', { token: users.studentToken });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-session-token'), null);
  });

  test('صفحات الاختبار العامة تجدد الجلسة أيضًا', async () => {
    const res = await request('/exam/NOPE0000', { token: agedToken(users.student, 3) });
    assert.equal(res.status, 404);
    assert.ok(res.headers.get('x-session-token'), 'فتح رابط الاختبار يكفي لتجديدها');
  });

  test('توكن منتهٍ لا يُجدَّد ويُرفض', async () => {
    const expired = jwt.sign(
      { id: users.student._id, role: 'student', exp: Math.floor(Date.now() / 1000) - 60 },
      process.env.JWT_SECRET
    );
    const res = await request('/auth/me', { token: expired });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('x-session-token'), null);
  });

  test('المتصفح يستطيع قراءة ترويسة التجديد من نطاق آخر', async () => {
    const res = await request('/auth/me', { token: agedToken(users.student, 2) });
    const exposed = (res.headers.get('access-control-expose-headers') || '').toLowerCase();
    assert.ok(exposed.includes('x-session-token'), exposed);
  });
});
