-- 017: الخدمات (agency) بجانب الكورسات — نفس الجدول بنوع مختلف، فالحجز والأقساط والإيصالات والتايم لاين تشتغل بنفس الطريقة
ALTER TABLE courses ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'course';
ALTER TABLE courses DROP CONSTRAINT IF EXISTS courses_kind_check;
ALTER TABLE courses ADD CONSTRAINT courses_kind_check CHECK (kind IN ('course','service'));
