import type { MenuItem, OfferItem } from './types';

/**
 * Central mapping of Nectar assets placed in `web/public/images/`.
 * Images gracefully fall back to Boost-style color blocks until generated files are added.
 */
export const STATIC_IMAGES = {
  heroDrinks: '/images/hero-drinks.png',
  customCocktailBanner: '/images/custom-cocktail-banner.png',
  loyaltyCup: '/images/loyalty-card-cup.png',
  staffBadge: '/images/pos-staff-badge.png',
};

export function getMenuImage(item: MenuItem): string {
  if (item.image_url) return item.image_url;
  const n = item.name;
  if (n.includes('برتقال') || n.includes('جزر')) return '/images/menu-orange-carrot.png';
  if (n.includes('كوكتيل نكتار')) return '/images/menu-nectar-cocktail.png';
  if (n.includes('بروتين') || n.includes('شوكولا')) return '/images/menu-protein-smoothie.png';
  if (n.includes('وافل') || n.includes('لوتس')) return '/images/menu-waffle-lotus.png';
  return STATIC_IMAGES.loyaltyCup;
}

export function getOfferImage(offer: OfferItem): string {
  if (offer.image_url) return offer.image_url;
  if (offer.title.includes('الثنائي')) return '/images/offer-duo.png';
  if (offer.title.includes('العائلية') || offer.type === 'package') return '/images/offer-family-pack.png';
  return STATIC_IMAGES.heroDrinks;
}

export function getCategoryTheme(category: string): {
  bg: string;
  chipActive: string;
  badge: string;
  accentText: string;
  label: string;
} {
  if (category.includes('طبيعية')) {
    return {
      bg: 'bg-[#fff4e5]',
      chipActive: 'bg-[#ff6b00] text-white border-[#ff6b00]',
      badge: 'bg-[#ff6b00] text-white',
      accentText: 'text-[#d95400]',
      label: 'فريش يومياً',
    };
  }
  if (category.includes('كوكتيل')) {
    return {
      bg: 'bg-[#fdebf2]',
      chipActive: 'bg-[#ec2a6e] text-white border-[#ec2a6e]',
      badge: 'bg-[#ec2a6e] text-white',
      accentText: 'text-[#c91c59]',
      label: 'الأكثر طلباً',
    };
  }
  if (category.includes('جيم') || category.includes('طاقة')) {
    return {
      bg: 'bg-[#eef7e4]',
      chipActive: 'bg-[#6ec425] text-[#112613] border-[#6ec425]',
      badge: 'bg-[#173a1f] text-[#b4f26b]',
      accentText: 'text-[#2c6610]',
      label: 'بروتين وطاقة',
    };
  }
  if (category.includes('وافل') || category.includes('بوظة')) {
    return {
      bg: 'bg-[#fff9e0]',
      chipActive: 'bg-[#ffd000] text-[#182218] border-[#ffd000]',
      badge: 'bg-[#7c3f1c] text-[#ffe9b3]',
      accentText: 'text-[#7c3f1c]',
      label: 'حلو وسهرة',
    };
  }
  return {
    bg: 'bg-[#f1f4ea]',
    chipActive: 'bg-[#173a1f] text-white border-[#173a1f]',
    badge: 'bg-[#173a1f] text-white',
    accentText: 'text-[#173a1f]',
    label: 'نكتار',
  };
}
