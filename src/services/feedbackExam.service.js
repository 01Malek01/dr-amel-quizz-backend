const Session = require('../models/Session');
const { FEEDBACK_RETAKE_HOURS } = require('../constants');

const RETAKE_MS = FEEDBACK_RETAKE_HOURS * 60 * 60 * 1000;

// آخر مرة أنهى فيها الطالب الاختبار وسُجّلت نتيجته
const lastCompletedSession = (userId, examId) =>
  Session.findOne({ user: userId, exam: examId, status: 'completed' }).sort({
    completedAt: -1,
    startedAt: -1,
  });

// متى يستطيع الطالب إعادة الاختبار: بعد 48 ساعة من إنهائه آخر مرة
const retakeAtFor = (session) =>
  new Date(new Date(session.completedAt || session.startedAt).getTime() + RETAKE_MS);

const canRetake = (session) => Date.now() >= retakeAtFor(session).getTime();

/*
 * رقم كل مرة أدى فيها الطالب الاختبار (1 ثم 2 …)، لأن للطالب الآن أكثر من سجل
 * في الاختبار الواحد. يعيد Map من معرّف الجلسة إلى رقمها.
 */
const takeNumbers = async (filter) => {
  const sessions = await Session.find(filter).sort({ startedAt: 1, _id: 1 }).select('user exam');
  const counts = new Map();
  const numbers = new Map();
  for (const s of sessions) {
    const key = `${s.user}|${s.exam}`;
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    numbers.set(String(s._id), n);
  }
  return numbers;
};

module.exports = { lastCompletedSession, retakeAtFor, canRetake, takeNumbers };
