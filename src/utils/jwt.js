const jwt = require('jsonwebtoken');

/*
 * مدة الجلسة بحسب الدور. الطلاب يفتحون روابط الاختبارات على مدى أسابيع، فجلستهم
 * طويلة؛ والمسؤول أقصر لأن حسابه يملك صلاحيات كاملة. وفي الحالتين تتجدد الجلسة
 * مع الاستخدام (انظر renewIfAged في middleware/auth.js)، فلا يُطلب الدخول ممن يستخدم
 * المنصة فعلًا.
 */
const lifetimeFor = (user) =>
  user.role === 'student'
    ? process.env.STUDENT_JWT_EXPIRES_IN || '180d'
    : process.env.JWT_EXPIRES_IN || '7d';

const signToken = (user) =>
  jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, {
    expiresIn: lifetimeFor(user),
  });

const verifyToken = (token) => jwt.verify(token, process.env.JWT_SECRET);

module.exports = { signToken, verifyToken };
