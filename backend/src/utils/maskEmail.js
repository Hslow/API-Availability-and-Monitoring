// Email addresses are personal data: logs show only enough to recognise them.
//   "student01@student.uni.edu.my" -> "st***@student.uni.edu.my"
function maskEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return '(none)';
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  return `${local.slice(0, Math.min(2, Math.max(1, local.length - 1)))}***${email.slice(at)}`;
}

module.exports = { maskEmail };
