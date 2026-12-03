require('dotenv').config?.();
// نسخة ملفات الواجهة: بتتغير تلقائيًا مع كل تعديل في app.css، فالمتصفحات ما تفضلش ماسكة CSS قديم
const assetStamp = (() => {
  try { return Math.floor(require('fs').statSync(require('path').join(__dirname, 'public/css/app.css')).mtimeMs / 1000).toString(36); }
  catch (e) { return '0'; }
})();
module.exports = {
  databaseUrl: process.env.DATABASE_URL || 'postgres://localhost:5433/kayan_dev',
  dbSsl: /sslmode=require|neon\.tech|supabase/.test(process.env.DATABASE_URL || ''),
  sessionSecret: process.env.SESSION_SECRET || 'dev-insecure-secret-change-me',
  port: parseInt(process.env.PORT || '3000', 10),
  adminEmail: process.env.ADMIN_EMAIL || 'admin@kayan.local',
  adminPassword: process.env.ADMIN_PASSWORD || 'admin123456',
  sheetFeedToken: process.env.SHEET_FEED_TOKEN || '',
  runCron: process.env.RUN_CRON !== 'false',
  cronSecret: process.env.CRON_SECRET || '',
  whatsappAdapter: process.env.WHATSAPP_ADAPTER || 'mock',
  whatsappWebhookSecret: process.env.WHATSAPP_WEBHOOK_SECRET || '',
  metaVerifyToken: process.env.META_VERIFY_TOKEN || '',
  metaAppSecret: process.env.META_APP_SECRET || '',
  metaPhoneNumberId: process.env.META_PHONE_NUMBER_ID || '',
  aiApiKey: process.env.AI_API_KEY || '',
  aiApiUrl: process.env.AI_API_URL || '',
  aiModel: process.env.AI_MODEL || '',
  env: process.env.NODE_ENV || 'development',
  assetVersion: (process.env.ASSET_VERSION || '10') + '-' + assetStamp
};

// في الإنتاج: ارفض الإقلاع بأسرار مفقودة بدل العمل بقيم افتراضية معروفة
if (process.env.NODE_ENV === 'production') {
  for (const k of ['SESSION_SECRET', 'DATABASE_URL', 'CRON_SECRET']) {
    if (!process.env[k]) throw new Error('Missing required env: ' + k);
  }
  if (!process.env.ADMIN_PASSWORD) {
    console.warn('WARNING: using default admin password — set ADMIN_PASSWORD immediately');
  }
}
