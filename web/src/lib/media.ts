import type { MenuItem, OfferItem } from './types';

const BASE = import.meta.env.BASE_URL;

export function assetUrl(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '');
  return `${BASE}${clean}`;
}

/**
 * Central mapping of Nectar assets placed in `web/public/images/`.
 * Uses Vite BASE_URL so paths work both locally (`/`) and on GitHub Pages (`/nectar/`).
 */
export const STATIC_IMAGES = {
  heroDrinks: assetUrl('images/hero-drinks.png'),
  customCocktailBanner: assetUrl('images/custom-cocktail-banner.png'),
  loyaltyCup: assetUrl('images/loyalty-card-cup.png'),
  staffBadge: assetUrl('images/pos-staff-badge.png'),
  icon: assetUrl('icon.svg'),
};

export function resolveImageUrl(url: string | null | undefined, fallback: string): string {
  if (!url) return fallback;
  if (url.startsWith('/images/')) return assetUrl(url);
  return url;
}

export function getMenuImage(item: MenuItem): string {
  if (item.image_url) return resolveImageUrl(item.image_url, STATIC_IMAGES.loyaltyCup);
  const n = item.name;
  if (n.includes('برتقال') || n.includes('جزر')) return assetUrl('images/menu-orange-carrot.png');
  if (n.includes('كوكتيل نكتار')) return assetUrl('images/menu-nectar-cocktail.png');
  if (n.includes('بروتين') || n.includes('شوكولا')) return assetUrl('images/menu-protein-smoothie.png');
  if (n.includes('وافل') || n.includes('لوتس')) return assetUrl('images/menu-waffle-lotus.png');
  return STATIC_IMAGES.loyaltyCup;
}

export function getOfferImage(offer: OfferItem): string {
  if (offer.image_url) return resolveImageUrl(offer.image_url, STATIC_IMAGES.heroDrinks);
  if (offer.title.includes('الثنائي')) return assetUrl('images/offer-duo.png');
  if (offer.title.includes('العائلية') || offer.type === 'package') return assetUrl('images/offer-family-pack.png');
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
