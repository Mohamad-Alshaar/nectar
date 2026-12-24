export interface DeliveryArea {
  id: number;
  name: string;
  fee: number;
}

export interface CustomCocktailSize {
  label: string;
  basePrice: number;
}

export interface ShopStatus {
  isOpen: boolean;
  effectiveStatus: 'open' | 'closed';
  manualStatus: 'open' | 'closed' | 'auto';
  openTime: string;
  closeTime: string;
  timezone: string;
  currentLocalTime: string;
  firstOrderDiscountOn: boolean;
  firstOrderDiscountPct: number;
  inviteRewardType: 'percentage' | 'free_delivery';
  inviteRewardPct: number;
  stampGoal: number;
  defaultDeliveryFee?: number;
  deliveryAreas?: DeliveryArea[];
  customCocktailSizes?: CustomCocktailSize[];
  customCocktailIncludedFruits?: number;
  customCocktailExtraFruitPrice?: number;
}

export interface MenuSize {
  label: string;
  price: number;
}

export interface MenuItem {
  id: number;
  category: string;
  name: string;
  ingredients: string | null;
  image_url: string | null;
  sizes: MenuSize[];
  calories: number | null;
  protein: number | null;
  out_of_stock: boolean;
  mood_tags: string[];
}

export interface ExtraItem {
  id: number;
  name: string;
  price: number;
  available: boolean;
}

export interface OfferItem {
  id: number;
  type: 'offer' | 'package';
  title: string;
  description: string | null;
  image_url: string | null;
  old_price: number | null;
  price: number;
  active: boolean;
}

export interface ContactItem {
  id: number;
  label: string;
  phone: string;
  order_index: number;
}

export interface HomeCatalog {
  shopStatus: ShopStatus;
  contacts: ContactItem[];
  menu: MenuItem[];
  extras: ExtraItem[];
  offers: OfferItem[];
}

export interface CustomerUser {
  id: number;
  name: string;
  phone: string;
  stamps: number;
  orders_count: number;
  invite_code: string;
  invited_by: number | null;
  is_blocked: boolean;
  created_at: string;
}

export interface CustomerProfileResponse {
  customer: CustomerUser;
  stampGoal: number;
  stampsRemaining: number;
  stampRewardReady: boolean;
  eligibleForFirstOrderDiscount: boolean;
  firstOrderDiscountPct: number;
  invitedCount: number;
}

export type OrderItemKind = 'menu' | 'offer' | 'extra' | 'custom_cocktail';

export interface CartItem {
  key: string;
  kind: OrderItemKind;
  itemId?: number;
  offerId?: number;
  extraId?: number;
  extraIds?: number[];
  fruits?: string[];
  name: string;
  size: string;
  /** Display estimate only — server ALWAYS recalculates real price from DB! */
  unitPrice: number;
  qty: number;
  sugar?: string;
  ice?: string;
  texture?: string;
  extras?: string[];
  notes?: string;
  isCustomCocktail?: boolean;
}

/** Strict payload sent to server RPCs — NO client unitPrice ever transmitted! */
export interface ServerOrderItemPayload {
  kind: OrderItemKind;
  itemId?: number;
  offerId?: number;
  extraId?: number;
  extraIds?: number[];
  fruits?: string[];
  size?: string;
  qty: number;
  sugar?: string;
  ice?: string;
  texture?: string;
  notes?: string;
}

export function toServerItemPayload(item: CartItem): ServerOrderItemPayload {
  const payload: ServerOrderItemPayload = {
    kind: item.kind,
    qty: item.qty,
  };
  if (item.kind === 'menu') {
    payload.itemId = item.itemId;
    payload.size = item.size;
  } else if (item.kind === 'offer') {
    payload.offerId = item.offerId;
  } else if (item.kind === 'extra') {
    payload.extraId = item.extraId;
  } else if (item.kind === 'custom_cocktail') {
    payload.size = item.size;
    payload.fruits = item.fruits;
  }
  if (item.extraIds?.length) payload.extraIds = item.extraIds;
  if (item.sugar) payload.sugar = item.sugar;
  if (item.ice) payload.ice = item.ice;
  if (item.texture) payload.texture = item.texture;
  if (item.notes) payload.notes = item.notes;
  return payload;
}

export interface OrderRecord {
  id: number;
  source: 'app' | 'pos';
  customer_id: number | null;
  customer_name: string;
  phone: string | null;
  type: 'delivery' | 'pickup';
  address_type: 'بيت' | 'محل' | null;
  area: string | null;
  address_detail: string | null;
  shop_name: string | null;
  pickup_time: string | null;
  items: CartItem[];
  subtotal: number;
  discount: number;
  manual_price_override: {
    originalPrice: number;
    finalPrice: number;
    diff: number;
    overriddenBy: string;
    overriddenAt: string;
  } | null;
  delivery_fee: number;
  total: number;
  paid: number;
  status: 'prep' | 'driver' | 'completed' | 'cancelled';
  assigned_driver_id: string | null;
  invoice_sent: boolean;
  rating: number | null;
  feedback_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderTracking {
  id: number;
  status: 'prep' | 'driver' | 'completed' | 'cancelled';
  type: 'delivery' | 'pickup';
  items: CartItem[];
  subtotal: number;
  discount: number;
  deliveryFee: number;
  total: number;
  paid: number;
  rating: number | null;
  feedbackNote: string | null;
  createdAt: string;
  updatedAt: string;
}
