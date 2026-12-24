-- =====================================================================
-- Nectar Backend — Phase 2: Sample Catalog Seed Data
-- Adds sample contacts, extras, and offers/packages (idempotent).
-- =====================================================================

-- Configure realistic default settings (only updates singleton row id = 1)
update public.settings
set
  open_time = '09:00',
  close_time = '23:30',
  manual_status = 'auto',
  timezone = 'Asia/Damascus',
  first_order_discount_on = true,
  first_order_discount_pct = 10.00,
  invite_reward_type = 'free_delivery',
  invite_reward_pct = 0.00,
  stamp_goal = 6
where id = 1;

-- Sample contacts
insert into public.contacts (label, phone, order_index)
select v.label, v.phone, v.order_index
from (
  values
    ('الطلب والاستفسار', '0900000001', 1),
    ('واتساب المحل', '0900000002', 2)
) as v(label, phone, order_index)
where not exists (
  select 1 from public.contacts c where c.label = v.label
);

-- Sample extras
insert into public.extras (name, price, available)
values
  ('قشطة بلدية إضافية', 8000, true),
  ('مكسرات مشكلة', 10000, true),
  ('عسل طبيعي', 7000, true),
  ('سكوب بروتين إضافي', 15000, true)
on conflict (name) do nothing;

-- Sample offers & packages
insert into public.offers_packages (type, title, description, image_url, old_price, price, active)
select v.type, v.title, v.description, v.image_url, v.old_price, v.price, v.active
from (
  values
    (
      'offer',
      'عرض الثنائي المنعش',
      '2 عصير برتقال وجزر فريش حجم وسط بسعر خاص',
      null::text,
      44000::numeric(12,2),
      35000::numeric(12,2),
      true
    ),
    (
      'package',
      'باقة السهرة العائلية',
      '2 كوكتيل نكتار الخاص كبير + 2 وافل لوتس وبوظة فانيليا',
      null::text,
      180000::numeric(12,2),
      150000::numeric(12,2),
      true
    )
) as v(type, title, description, image_url, old_price, price, active)
where not exists (
  select 1 from public.offers_packages o where o.title = v.title
);
