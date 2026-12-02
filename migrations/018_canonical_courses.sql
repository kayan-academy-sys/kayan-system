-- 018: قائمة الكورسات المعتمدة من الإدارة + الباقات (كل اتنين + الدبلومة الكاملة، بدون AI) + خدمة الأجنسي
-- الأسعار صفر مؤقتًا: الأدمن يحدد السعر من صفحة الكورسات والباقات قبل أي حجز.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS package_id INT REFERENCES packages(id);

INSERT INTO courses (name, base_price, status, kind) VALUES
  ('كورس التسويق الالكتروني', 0, 'active', 'course'),
  ('كورس الجرافيك', 0, 'active', 'course'),
  ('كورس التصوير ومونتاج الفيديوهات', 0, 'active', 'course'),
  ('كورس الـ AI', 0, 'inactive', 'course'),
  ('خدمات الأجنسي', 0, 'active', 'service')
ON CONFLICT (name) DO NOTHING;

INSERT INTO packages (name, description, price, status)
SELECT v.name, v.descr, 0, 'active' FROM (VALUES
  ('باقة التسويق + الجرافيك', 'كورسين: التسويق الالكتروني والجرافيك'),
  ('باقة التسويق + التصوير والمونتاج', 'كورسين: التسويق الالكتروني والتصوير والمونتاج'),
  ('باقة الجرافيك + التصوير والمونتاج', 'كورسين: الجرافيك والتصوير والمونتاج'),
  ('دبلومة كاملة', 'التسويق الالكتروني + الجرافيك + التصوير والمونتاج')
) AS v(name, descr)
WHERE NOT EXISTS (SELECT 1 FROM packages p WHERE p.name = v.name);

INSERT INTO package_courses (package_id, course_id)
SELECT p.id, c.id FROM (VALUES
  ('باقة التسويق + الجرافيك','كورس التسويق الالكتروني'),
  ('باقة التسويق + الجرافيك','كورس الجرافيك'),
  ('باقة التسويق + التصوير والمونتاج','كورس التسويق الالكتروني'),
  ('باقة التسويق + التصوير والمونتاج','كورس التصوير ومونتاج الفيديوهات'),
  ('باقة الجرافيك + التصوير والمونتاج','كورس الجرافيك'),
  ('باقة الجرافيك + التصوير والمونتاج','كورس التصوير ومونتاج الفيديوهات'),
  ('دبلومة كاملة','كورس التسويق الالكتروني'),
  ('دبلومة كاملة','كورس الجرافيك'),
  ('دبلومة كاملة','كورس التصوير ومونتاج الفيديوهات')
) AS m(pn, cn)
JOIN packages p ON p.name = m.pn JOIN courses c ON c.name = m.cn
ON CONFLICT DO NOTHING;
