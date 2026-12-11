// Product groups for the sales reports (Coffee drinks, Hot drinks, Tea drinks, Cold drinks, Desserts…).
// Each till item gets a group automatically (from the website menu's category, then from words in its name);
// managers can change any item's group and add / rename groups (saved on the server: /api/product-groups).
import { ITEMS, EXTRAS } from '../../site/src/menu.js';

export const DEFAULT_GROUPS = ['Coffee drinks', 'Hot drinks', 'Tea drinks', 'Cold drinks', 'Desserts', 'Food', 'Combos', 'Take-home coffee & tea', 'Shop & gifts', 'Snacks & nuts', 'Events & services', 'Extras & add-ons', 'Other'];

const MENU_CAT = new Map([...ITEMS, ...EXTRAS].filter((x) => /^\d+$/.test(String(x.id))).map((x) => [Number(x.id), x.cat]));
// words are matched at their start ("mojito" also finds "Mojitos", "cake" finds "Cakes")
const W = (...w) => new RegExp(`(^|[^a-z])(${w.join('|')})`, 'i');
const EXTRA = /^(add|extra|\+)\b/i;
const SHOP = W('bag', 'mahfaza', 'candle', 'sticker', 'notebook', 'note book', 'ajinda', 'pin ', 'pin$', 'hoodie', 'thermos', 'mug', 'maker', 'machine', 'box coconut', 'vip box', 'jozieh', 'gift', 'tote', 'toot', 'tot bag', 'wallet', 'cups', 'coaster', 'coster', 'kufiya', 't-shirt', 'tshirt', 'soap', 'hanger', 'pillow', 'scarf', 'tissue', 'belt', 'medal', 'vaze', 'toys', 'fanoos', 'brooch', 'brosh', 'agwa', 'ramadan box', 'wood bag', 'doll', 'backpack', 'bottle', 'pastel', 'vest', 'tatrez', 'story', 'cezve', 'bracelet', 'book', 'packet', 'mother in law', 'love u');
const TAKEAWAY = /takeaway|\b\d+ ?oz\b|\b\d+ ?ml\b/i;
const PACKED = /\b\d+ ?(gr|g|kg|kilo)\b|capsule|beans|trendyol|\b(booster|elegance|harmony)\b/i;
const COLD = W('ice', 'iced', 'frapp', 'fra\\.', 'milkshake', 'shake', 'smoothie', 'soda', 'mojito', 'boba', 'lemonad', 'juice', 'red ?bull', 'water', 'cold', 'sparkling', 'refresher', 'affogato');
const TEA = W('tea', 'çay', 'chai', 'karak', 'kark', 'matcha', 'herbal');
const HOT = W('hot chocolate', 'salep', 'sahlep', 'sahlab');
const COFFEE = W('espresso', 'epresso', 'macchiato', 'mechato', 'cortado', 'cappuccino', 'cuppuccino', 'latte', 'flat white', 'americano', 'mocha', 'turkish coffee', 'coffee', 'filter', 'debik', 'dibek', 'brew', 'kahve');
const DESSERT = W('cake', 'cupcake', 'cheesecake', 'san ?sebastian', 'sansabastian', 'brownie', 'cookie', 'tart', 'pie', 'mousse', 'creme', 'brul', 'maamoul', 'maemul', 'maameul', 'mamul', 'mamull', 'kaak', 'baklava', 'bklava', 'tiramisu', 'dessert', 'sweet', 'halva', 'basbous', 'bassbos', 'pancake', 'waffle', 'bites', 'kraker', 'cracker', 'chocola', 'biscuit', 'biskuvit', 'qatayef', 'halawet', 'helba', 'fingers', 'black forest', 'cinnabon', 'um ali', 'popcorn', 'kek', 'kunefe', 'künefe', 'pastr', 'crispy', 'makroot', 'makrout', 'cocomore');
const NUTS = W('cashew', 'walnut', 'almond', 'nuts', 'peanut', 'hazelnuts', 'pistachios');
const EVENTS = W('taxi', 'event', 'ikram', 'rent', 'hall', 'booking') ;
const FOOD = W('croissant', 'sandwich', 'toast', 'breakfast', 'bagel', 'zaatar', 'salad', 'salat', 'plate', 'egg', 'menemen', 'simit');
const AR = [[/شاي|كرك|ماتشا/, 'Tea drinks'], [/سحلب/, 'Hot drinks'], [/عصير|بارد|ليموناد/, 'Cold drinks'], [/قهوة|اسبريسو|لاتيه/, 'Coffee drinks'],
  [/حلو|كيك|معمول|كعك|بسبوسة|حلبة|بسكويت|قطايف/, 'Desserts'], [/كرواسان|فطور|زعتر|سندويش/, 'Food'], [/صحن|هدية|كوب|فانوس/, 'Shop & gifts']];

/** The automatic group of a till item. */
export function autoGroup(itemNo, name) {
  const n = String(name || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  if (EXTRA.test(n)) return 'Extras & add-ons';
  if (/^combo/i.test(n)) return 'Combos';
  const cat = MENU_CAT.get(Number(itemNo));
  if (cat === 'sweet') return 'Desserts';
  if (cat === 'savoury') return 'Food';
  if (cat === 'combo') return 'Combos';
  if (cat === 'home') return 'Take-home coffee & tea';
  if (cat === 'shop') return 'Shop & gifts';
  if (cat === 'iced' || cat === 'fresh') return 'Cold drinks';
  if (cat === 'turkish') return TEA.test(n) ? 'Tea drinks' : 'Coffee drinks';
  if (cat === 'coffee') return HOT.test(n) && !COFFEE.test(n) ? 'Hot drinks' : 'Coffee drinks';
  // till-only items: by words in the name (a drink in a takeaway cup is a drink, a packet in grams is to take home)
  if (EVENTS.test(n) || /ايجار|قاعة|القاعه|مناسبة/.test(n)) return 'Events & services';
  const drink = TAKEAWAY.test(n);
  if (!drink && SHOP.test(n)) return 'Shop & gifts';
  if (COLD.test(n)) return 'Cold drinks';
  if (!drink && PACKED.test(n) && (TEA.test(n) || COFFEE.test(n) || /cardamom|mastic|hazelnut|trendyol|booster|elegance|harmony/i.test(n))) return 'Take-home coffee & tea';
  if (HOT.test(n)) return 'Hot drinks';
  if (TEA.test(n)) return 'Tea drinks';
  if (COFFEE.test(n)) return 'Coffee drinks';
  if (DESSERT.test(n)) return 'Desserts';
  if (NUTS.test(n)) return 'Snacks & nuts';
  if (FOOD.test(n)) return 'Food';
  for (const [re, g] of AR) if (re.test(n)) return g;
  return 'Other';
}

/** { groups, map } from the server (map: itemNo → group chosen by a person), merged with the defaults. */
export function groupOf(cfg, itemNo, name) {
  const chosen = cfg?.map?.[itemNo];
  if (chosen) return chosen;
  const auto = autoGroup(itemNo, name);
  return cfg?.aliases?.[auto] || auto; // a renamed group
}
export function groupList(cfg) {
  return [...new Set([...(cfg?.groups?.length ? cfg.groups : DEFAULT_GROUPS)])];
}
