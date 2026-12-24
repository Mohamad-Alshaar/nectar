-- =====================================================================
-- Nectar Backend — Phase 1: Sample Seed Data (4 menu items)
-- Safe test records to verify database + REST API connection.
-- Re-running this script will not duplicate rows.
-- =====================================================================

insert into public.menu_items (
  category,
  name,
  ingredients,
  image_url,
  sizes,
  calories,
  protein,
  out_of_stock,
  mood_tags
)
select v.category, v.name, v.ingredients, v.image_url, v.sizes, v.calories, v.protein, v.out_of_stock, v.mood_tags
from (
  values
    (
      'عصائر طبيعية',
      'برتقال وجزر فريش',
      'برتقال طبيعي، جزر طازج، رشة عسل',
      null::text,
      '[{"label": "صغير", "price": 15000}, {"label": "وسط", "price": 22000}, {"label": "كبير", "price": 30000}]'::jsonb,
      145,
      2.1::numeric(6,2),
      false,
      array['منعش', 'صباحي', 'خفيف']
    ),
    (
      'كوكتيلات',
      'كوكتيل نكتار الخاص',
      'فراولة، موز، مانجو، حليب بارد، قشطة',
      null::text,
      '[{"label": "وسط", "price": 32000}, {"label": "كبير", "price": 45000}]'::jsonb,
      320,
      7.5::numeric(6,2),
      false,
      array['مروق', 'حلو', 'فخم']
    ),
    (
      'جيم وطاقة',
      'سموذي بروتين شوكولا وموز',
      'موز، سكوب بروتين شوكولا، شوفان، زبدة فول سوداني، حليب',
      null::text,
      '[{"label": "وسط", "price": 40000}, {"label": "كبير", "price": 55000}]'::jsonb,
      460,
      32.0::numeric(6,2),
      false,
      array['طاقة', 'رياضي', 'شبعان']
    ),
    (
      'وافل وبوظة',
      'وافل لوتس وبوظة فانيليا',
      'وافل مقرمش، صوص لوتس، كرة بوظة فانيليا، بسكويت مفتت',
      null::text,
      '[{"label": "عادي", "price": 45000}, {"label": "دبل", "price": 65000}]'::jsonb,
      540,
      8.0::numeric(6,2),
      false,
      array['سعيد', 'حلو', 'سهرات']
    )
) as v(category, name, ingredients, image_url, sizes, calories, protein, out_of_stock, mood_tags)
where not exists (
  select 1 from public.menu_items m where m.name = v.name
);
