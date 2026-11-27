const path = require('path');

/** Tailwind 构建配置：内容来自单页 HTML 与云端脚本中的 class 字符串 */
module.exports = {
  content: [
    path.join(__dirname, 'web', 'index.html'),
    path.join(__dirname, 'web', '404.html'),
    path.join(__dirname, 'web', 'js', '*.js')
  ],
  theme: {
    extend: {
      boxShadow: {
        soft: '0 18px 45px -24px rgba(15, 23, 42, 0.28)',
        card: '0 24px 60px -28px rgba(15, 23, 42, 0.32)',
        glow: '0 18px 34px -14px rgba(37, 99, 235, 0.60)'
      }
    }
  },
  plugins: []
};
