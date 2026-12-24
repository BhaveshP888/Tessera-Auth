export const COLLECTION_LUCIDE_ICON_PREFIX = 'lucide:' as const;

/**
 * Fast synchronous starter subset used for instant first paint before the
 * lazy full Lucide icon catalog (1,500+ icons) finishes loading.
 */
export const COLLECTION_LUCIDE_ICON_KEYS = [
  'folder',
  'book',
  'code',
  'terminal',
  'globe',
  'shield',
  'lock',
  'key',
  'briefcase',
  'graduation-cap',
  'sparkles',
  'star',
  'heart',
  'bookmark',
  'palette',
  'camera',
  'music',
  'gamepad-2',
  'film',
  'newspaper',
  'wrench',
  'cpu',
  'database',
  'cloud',
  'compass',
  'map-pin',
  'shopping-bag',
  'wallet',
  'utensils',
  'plane',
  'home',
  'lightbulb',
] as const;

export type FeaturedCollectionLucideIconKey = (typeof COLLECTION_LUCIDE_ICON_KEYS)[number];
/** Any kebab-case icon name exported by lucide-react (e.g. 'rocket', 'graduation-cap'). */
export type CollectionLucideIconKey = string;

export interface CollectionEmojiEntry {
  emoji: string;
  name: string;
  category: CollectionEmojiCategory;
  keywords: string;
}

export const COLLECTION_EMOJI_CATEGORIES = [
  'Work & Dev',
  'Learning & Media',
  'Travel & Places',
  'Food & Drink',
  'Lifestyle & Health',
  'Nature & Science',
  'Objects & Finance',
  'Symbols & Vibes',
] as const;

export type CollectionEmojiCategory = (typeof COLLECTION_EMOJI_CATEGORIES)[number];

export const COLLECTION_EMOJI_CATALOG: readonly CollectionEmojiEntry[] = [
  // Work & Dev
  { emoji: '💻', name: 'Laptop', category: 'Work & Dev', keywords: 'code computer dev tech programming' },
  { emoji: '🖥️', name: 'Desktop', category: 'Work & Dev', keywords: 'monitor screen computer setup workstation' },
  { emoji: '⌨️', name: 'Keyboard', category: 'Work & Dev', keywords: 'typing mechanical code input' },
  { emoji: '🛠️', name: 'Tools', category: 'Work & Dev', keywords: 'build wrench engineering fix utilities' },
  { emoji: '⚙️', name: 'Gear', category: 'Work & Dev', keywords: 'settings config system automation ops' },
  { emoji: '🧩', name: 'Puzzle', category: 'Work & Dev', keywords: 'plugin extension integration module api' },
  { emoji: '🐛', name: 'Bug', category: 'Work & Dev', keywords: 'debug issue error qa test' },
  { emoji: '📦', name: 'Package', category: 'Work & Dev', keywords: 'npm library bundle archive release' },
  { emoji: '🗄️', name: 'Archive Cabinet', category: 'Work & Dev', keywords: 'database storage files records' },
  { emoji: '📊', name: 'Bar Chart', category: 'Work & Dev', keywords: 'analytics data metrics dashboard stats' },
  { emoji: '📈', name: 'Growth Chart', category: 'Work & Dev', keywords: 'trending performance seo traffic finance' },
  { emoji: '📋', name: 'Clipboard', category: 'Work & Dev', keywords: 'tasks checklist todo notes plan' },
  { emoji: '📁', name: 'Folder', category: 'Work & Dev', keywords: 'directory collection group files' },
  { emoji: '📂', name: 'Open Folder', category: 'Work & Dev', keywords: 'directory files project workspace' },
  { emoji: '💼', name: 'Briefcase', category: 'Work & Dev', keywords: 'work job career business client' },
  { emoji: '🏢', name: 'Office', category: 'Work & Dev', keywords: 'company enterprise corp building' },
  { emoji: '📧', name: 'Email', category: 'Work & Dev', keywords: 'mail inbox newsletter message' },
  { emoji: '🔗', name: 'Link', category: 'Work & Dev', keywords: 'url reference bookmark web' },
  { emoji: '🌐', name: 'Globe', category: 'Work & Dev', keywords: 'web internet world browser domain' },
  { emoji: '☁️', name: 'Cloud', category: 'Work & Dev', keywords: 'saas hosting server infra aws' },
  { emoji: '🤖', name: 'Robot', category: 'Work & Dev', keywords: 'ai bot llm automation agent ml' },
  { emoji: '🧠', name: 'Brain', category: 'Work & Dev', keywords: 'ai knowledge mind ideas thinking psychology' },
  { emoji: '🔒', name: 'Lock', category: 'Work & Dev', keywords: 'security privacy auth password vault' },
  { emoji: '🛡️', name: 'Shield', category: 'Work & Dev', keywords: 'defense security cyber protection' },
  { emoji: '🔑', name: 'Key', category: 'Work & Dev', keywords: 'crypto token api access auth ssh' },
  { emoji: '📡', name: 'Satellite', category: 'Work & Dev', keywords: 'network radio signal comms api' },
  { emoji: '🎯', name: 'Target', category: 'Work & Dev', keywords: 'goal okr focus strategy roadmap' },
  { emoji: '🏗️', name: 'Construction', category: 'Work & Dev', keywords: 'wip architecture building infra' },
  { emoji: '🧪', name: 'Test Tube', category: 'Work & Dev', keywords: 'experiment lab beta prototype science' },
  { emoji: '🚀', name: 'Rocket', category: 'Work & Dev', keywords: 'launch startup deploy ship fast' },

  // Learning & Media
  { emoji: '📚', name: 'Books', category: 'Learning & Media', keywords: 'reading library study literature docs' },
  { emoji: '📖', name: 'Open Book', category: 'Learning & Media', keywords: 'read guide manual handbook essay' },
  { emoji: '📕', name: 'Red Book', category: 'Learning & Media', keywords: 'ebook textbook journal novel' },
  { emoji: '📝', name: 'Memo', category: 'Learning & Media', keywords: 'notes writing blog article draft' },
  { emoji: '✏️', name: 'Pencil', category: 'Learning & Media', keywords: 'write edit draw sketch design' },
  { emoji: '🎓', name: 'Graduation Cap', category: 'Learning & Media', keywords: 'school university course degree learn' },
  { emoji: '🏫', name: 'School', category: 'Learning & Media', keywords: 'education class academy study' },
  { emoji: '🔬', name: 'Microscope', category: 'Learning & Media', keywords: 'research paper science biology' },
  { emoji: '📰', name: 'Newspaper', category: 'Learning & Media', keywords: 'news press feed articles digest' },
  { emoji: '🎙️', name: 'Microphone', category: 'Learning & Media', keywords: 'podcast audio interview talk voice' },
  { emoji: '🎧', name: 'Headphones', category: 'Learning & Media', keywords: 'music podcast audio focus listen' },
  { emoji: '🎵', name: 'Music Note', category: 'Learning & Media', keywords: 'songs playlist album spotify' },
  { emoji: '🎸', name: 'Guitar', category: 'Learning & Media', keywords: 'instrument music rock tabs' },
  { emoji: '🎹', name: 'Piano', category: 'Learning & Media', keywords: 'keyboard synth production music' },
  { emoji: '🎬', name: 'Clapperboard', category: 'Learning & Media', keywords: 'movie film cinema video youtube' },
  { emoji: '📺', name: 'TV', category: 'Learning & Media', keywords: 'shows series streaming anime watch' },
  { emoji: '🍿', name: 'Popcorn', category: 'Learning & Media', keywords: 'movies entertainment cinema night' },
  { emoji: '📸', name: 'Camera', category: 'Learning & Media', keywords: 'photo photography lens gallery' },
  { emoji: '🎨', name: 'Palette', category: 'Learning & Media', keywords: 'design art ui ux color creative' },
  { emoji: '🖌️', name: 'Paintbrush', category: 'Learning & Media', keywords: 'illustration graphics canvas art' },
  { emoji: '🎮', name: 'Game Controller', category: 'Learning & Media', keywords: 'gaming video games steam retro' },
  { emoji: '🕹️', name: 'Joystick', category: 'Learning & Media', keywords: 'arcade retro indie games' },
  { emoji: '🎲', name: 'Dice', category: 'Learning & Media', keywords: 'board games tabletop random dnd' },
  { emoji: '♟️', name: 'Chess', category: 'Learning & Media', keywords: 'strategy board game tactics' },
  { emoji: '🎭', name: 'Theater', category: 'Learning & Media', keywords: 'drama culture acting stage' },
  { emoji: '🗣️', name: 'Speaking', category: 'Learning & Media', keywords: 'language talk conference presentation' },
  { emoji: '🌍', name: 'Languages', category: 'Learning & Media', keywords: 'world geography translate culture' },
  { emoji: '🧮', name: 'Abacus', category: 'Learning & Media', keywords: 'math algorithms cs calculation' },

  // Travel & Places
  { emoji: '✈️', name: 'Airplane', category: 'Travel & Places', keywords: 'flight trip travel vacation airport' },
  { emoji: '🗺️', name: 'World Map', category: 'Travel & Places', keywords: 'travel atlas route explore' },
  { emoji: '🧭', name: 'Compass', category: 'Travel & Places', keywords: 'navigate adventure explore guide' },
  { emoji: '📍', name: 'Pin', category: 'Travel & Places', keywords: 'location place map marker' },
  { emoji: '🏖️', name: 'Beach', category: 'Travel & Places', keywords: 'vacation holiday summer sea resort' },
  { emoji: '🏔️', name: 'Mountain', category: 'Travel & Places', keywords: 'hiking outdoor nature trek peak' },
  { emoji: '🏕️', name: 'Camping', category: 'Travel & Places', keywords: 'tent outdoors nature gear' },
  { emoji: '🏙️', name: 'Cityscape', category: 'Travel & Places', keywords: 'city urban travel architecture' },
  { emoji: '🏠', name: 'House', category: 'Travel & Places', keywords: 'home real estate interior living' },
  { emoji: '🏡', name: 'Garden Home', category: 'Travel & Places', keywords: 'home backyard property decor' },
  { emoji: '🚗', name: 'Car', category: 'Travel & Places', keywords: 'auto drive vehicle roadtrip' },
  { emoji: '🚲', name: 'Bicycle', category: 'Travel & Places', keywords: 'bike cycling commute fitness' },
  { emoji: '🚆', name: 'Train', category: 'Travel & Places', keywords: 'rail transit metro travel' },
  { emoji: '🚢', name: 'Ship', category: 'Travel & Places', keywords: 'cruise boat ferry sea' },
  { emoji: '🏨', name: 'Hotel', category: 'Travel & Places', keywords: 'stay booking airbnb lodging' },
  { emoji: '🧳', name: 'Luggage', category: 'Travel & Places', keywords: 'packing trip suitcase travel' },
  { emoji: '🗽', name: 'Landmark', category: 'Travel & Places', keywords: 'nyc usa monument tourism' },
  { emoji: '⛩️', name: 'Shrine', category: 'Travel & Places', keywords: 'japan travel asia temple' },
  { emoji: '🗼', name: 'Tower', category: 'Travel & Places', keywords: 'tokyo paris monument city' },
  { emoji: '🏛️', name: 'Museum', category: 'Travel & Places', keywords: 'history architecture gallery art' },

  // Food & Drink
  { emoji: '🍳', name: 'Cooking', category: 'Food & Drink', keywords: 'recipe breakfast kitchen chef' },
  { emoji: '🍕', name: 'Pizza', category: 'Food & Drink', keywords: 'food dinner restaurant italian' },
  { emoji: '🍔', name: 'Burger', category: 'Food & Drink', keywords: 'food lunch fastfood grill' },
  { emoji: '🍜', name: 'Noodles', category: 'Food & Drink', keywords: 'ramen soup asian food recipe' },
  { emoji: '🍣', name: 'Sushi', category: 'Food & Drink', keywords: 'japanese food dining restaurant' },
  { emoji: '🥗', name: 'Salad', category: 'Food & Drink', keywords: 'healthy nutrition diet vegan' },
  { emoji: '🥐', name: 'Bakery', category: 'Food & Drink', keywords: 'bread pastry baking dessert' },
  { emoji: '🍰', name: 'Cake', category: 'Food & Drink', keywords: 'dessert sweet baking party' },
  { emoji: '☕', name: 'Coffee', category: 'Food & Drink', keywords: 'cafe espresso latte morning brew' },
  { emoji: '🍵', name: 'Tea', category: 'Food & Drink', keywords: 'matcha green tea drink calm' },
  { emoji: '🍷', name: 'Wine', category: 'Food & Drink', keywords: 'drink bar vineyard tasting' },
  { emoji: '🍺', name: 'Beer', category: 'Food & Drink', keywords: 'brew pub drink craft' },
  { emoji: '🍹', name: 'Cocktail', category: 'Food & Drink', keywords: 'drink bar recipe party' },
  { emoji: '🛒', name: 'Groceries', category: 'Food & Drink', keywords: 'shopping cart market list' },

  // Lifestyle & Health
  { emoji: '💪', name: 'Fitness', category: 'Lifestyle & Health', keywords: 'gym workout strength exercise' },
  { emoji: '🏃', name: 'Running', category: 'Lifestyle & Health', keywords: 'cardio marathon sport jog' },
  { emoji: '🧘', name: 'Meditation', category: 'Lifestyle & Health', keywords: 'yoga mindfulness calm wellness' },
  { emoji: '⚽', name: 'Soccer', category: 'Lifestyle & Health', keywords: 'football sport match league' },
  { emoji: '🏀', name: 'Basketball', category: 'Lifestyle & Health', keywords: 'nba sport game' },
  { emoji: '🎾', name: 'Tennis', category: 'Lifestyle & Health', keywords: 'sport racket match' },
  { emoji: '🏊', name: 'Swimming', category: 'Lifestyle & Health', keywords: 'pool water sport cardio' },
  { emoji: '🩺', name: 'Health', category: 'Lifestyle & Health', keywords: 'medical doctor clinic wellness' },
  { emoji: '💊', name: 'Medicine', category: 'Lifestyle & Health', keywords: 'health pharmacy supplements' },
  { emoji: '😴', name: 'Sleep', category: 'Lifestyle & Health', keywords: 'rest recovery habit night' },
  { emoji: '👕', name: 'Fashion', category: 'Lifestyle & Health', keywords: 'clothes style outfit wardrobe' },
  { emoji: '👟', name: 'Sneakers', category: 'Lifestyle & Health', keywords: 'shoes gear streetwear running' },
  { emoji: '🛋️', name: 'Furniture', category: 'Lifestyle & Health', keywords: 'interior decor design sofa home' },
  { emoji: '🪴', name: 'Houseplant', category: 'Lifestyle & Health', keywords: 'garden plants green indoor' },
  { emoji: '🐶', name: 'Dog', category: 'Lifestyle & Health', keywords: 'pet puppy animal care' },
  { emoji: '🐱', name: 'Cat', category: 'Lifestyle & Health', keywords: 'pet kitten animal cute' },
  { emoji: '👨‍👩‍👧', name: 'Family', category: 'Lifestyle & Health', keywords: 'kids parents personal home' },
  { emoji: '🎁', name: 'Gifts', category: 'Lifestyle & Health', keywords: 'wishlist ideas presents birthday' },

  // Nature & Science
  { emoji: '🌱', name: 'Seedling', category: 'Nature & Science', keywords: 'growth garden nature start green' },
  { emoji: '🌲', name: 'Tree', category: 'Nature & Science', keywords: 'forest nature eco climate' },
  { emoji: '🌿', name: 'Herb', category: 'Nature & Science', keywords: 'botany plant green organic' },
  { emoji: '🌻', name: 'Flower', category: 'Nature & Science', keywords: 'garden bloom nature spring' },
  { emoji: '🌊', name: 'Ocean Wave', category: 'Nature & Science', keywords: 'sea surf water beach blue' },
  { emoji: '☀️', name: 'Sun', category: 'Nature & Science', keywords: 'weather solar energy bright' },
  { emoji: '🌙', name: 'Moon', category: 'Nature & Science', keywords: 'night space astronomy dark' },
  { emoji: '🪐', name: 'Planet', category: 'Nature & Science', keywords: 'space astronomy physics saturn' },
  { emoji: '🔭', name: 'Telescope', category: 'Nature & Science', keywords: 'space stars astronomy observe' },
  { emoji: '🧬', name: 'DNA', category: 'Nature & Science', keywords: 'biology genetics science biotech' },
  { emoji: '⚛️', name: 'Atom', category: 'Nature & Science', keywords: 'physics science react quantum' },
  { emoji: '⚡', name: 'Lightning', category: 'Nature & Science', keywords: 'energy power electric fast' },
  { emoji: '🔥', name: 'Fire', category: 'Nature & Science', keywords: 'hot trending urgent favorites' },
  { emoji: '❄️', name: 'Snowflake', category: 'Nature & Science', keywords: 'winter cold frozen ice' },
  { emoji: '🌈', name: 'Rainbow', category: 'Nature & Science', keywords: 'color spectrum pride creative' },
  { emoji: '🌦️', name: 'Weather', category: 'Nature & Science', keywords: 'climate forecast rain sun' },

  // Objects & Finance
  { emoji: '💰', name: 'Money Bag', category: 'Objects & Finance', keywords: 'finance cash wealth savings' },
  { emoji: '💵', name: 'Dollar', category: 'Objects & Finance', keywords: 'money budget pay bills currency' },
  { emoji: '💳', name: 'Credit Card', category: 'Objects & Finance', keywords: 'banking payments cards fintech' },
  { emoji: '🏦', name: 'Bank', category: 'Objects & Finance', keywords: 'finance investing account tax' },
  { emoji: '🧾', name: 'Receipt', category: 'Objects & Finance', keywords: 'invoice expense tax accounting' },
  { emoji: '💎', name: 'Gem', category: 'Objects & Finance', keywords: 'valuable favorite treasure luxury' },
  { emoji: '🛍️', name: 'Shopping Bag', category: 'Objects & Finance', keywords: 'buy store ecommerce wishlist' },
  { emoji: '🏷️', name: 'Tag', category: 'Objects & Finance', keywords: 'deals discounts coupon label' },
  { emoji: '⏰', name: 'Alarm', category: 'Objects & Finance', keywords: 'time schedule reminder productivity' },
  { emoji: '📅', name: 'Calendar', category: 'Objects & Finance', keywords: 'events dates planning schedule' },
  { emoji: '🔦', name: 'Flashlight', category: 'Objects & Finance', keywords: 'search inspect discover utility' },
  { emoji: '🧲', name: 'Magnet', category: 'Objects & Finance', keywords: 'attract save bookmarks leads' },
  { emoji: '📌', name: 'Pushpin', category: 'Objects & Finance', keywords: 'pin important sticky reference' },
  { emoji: '📎', name: 'Paperclip', category: 'Objects & Finance', keywords: 'attachment docs files reference' },
  { emoji: '🗂️', name: 'Index Dividers', category: 'Objects & Finance', keywords: 'organize tabs wiki catalog' },
  { emoji: '⚖️', name: 'Scales', category: 'Objects & Finance', keywords: 'legal law policy balance compare' },
  { emoji: '🧰', name: 'Toolbox', category: 'Objects & Finance', keywords: 'kit utilities hardware repair' },
  { emoji: '📷', name: 'Photo', category: 'Objects & Finance', keywords: 'camera video gear equipment' },

  // Symbols & Vibes
  { emoji: '⭐', name: 'Star', category: 'Symbols & Vibes', keywords: 'favorite top best starred' },
  { emoji: '🌟', name: 'Glowing Star', category: 'Symbols & Vibes', keywords: 'highlight curated awesome' },
  { emoji: '✨', name: 'Sparkles', category: 'Symbols & Vibes', keywords: 'magic ai new polish cool' },
  { emoji: '❤️', name: 'Heart', category: 'Symbols & Vibes', keywords: 'love favorite like personal' },
  { emoji: '💜', name: 'Purple Heart', category: 'Symbols & Vibes', keywords: 'love violet purple fave' },
  { emoji: '💙', name: 'Blue Heart', category: 'Symbols & Vibes', keywords: 'love blue calm fave' },
  { emoji: '💚', name: 'Green Heart', category: 'Symbols & Vibes', keywords: 'love green eco fave' },
  { emoji: '🧡', name: 'Orange Heart', category: 'Symbols & Vibes', keywords: 'love orange warm fave' },
  { emoji: '💛', name: 'Yellow Heart', category: 'Symbols & Vibes', keywords: 'love yellow gold fave' },
  { emoji: '🏆', name: 'Trophy', category: 'Symbols & Vibes', keywords: 'award win best achievement' },
  { emoji: '🎖️', name: 'Medal', category: 'Symbols & Vibes', keywords: 'honor military defense achievement' },
  { emoji: '💡', name: 'Lightbulb', category: 'Symbols & Vibes', keywords: 'idea inspiration tip insight' },
  { emoji: '✅', name: 'Checkmark', category: 'Symbols & Vibes', keywords: 'done verified approved complete' },
  { emoji: '🚩', name: 'Flag', category: 'Symbols & Vibes', keywords: 'important mark priority alert' },
  { emoji: '🔖', name: 'Bookmark', category: 'Symbols & Vibes', keywords: 'save read later reading' },
  { emoji: '♾️', name: 'Infinity', category: 'Symbols & Vibes', keywords: 'evergreen permanent always' },
  { emoji: '🔮', name: 'Crystal Ball', category: 'Symbols & Vibes', keywords: 'future trends ideas vision' },
  { emoji: '🚀', name: 'Launch', category: 'Symbols & Vibes', keywords: 'growth fast ship startup' },
  { emoji: '🎵', name: 'Vibe', category: 'Symbols & Vibes', keywords: 'sound music chill mood' },
  { emoji: '😎', name: 'Cool', category: 'Symbols & Vibes', keywords: 'fun personal chill vibe' },
  { emoji: '🤫', name: 'Secret', category: 'Symbols & Vibes', keywords: 'private hidden vault quiet' },
  { emoji: '👀', name: 'Eyes', category: 'Symbols & Vibes', keywords: 'watch check look later' },
  { emoji: '❓', name: 'Question', category: 'Symbols & Vibes', keywords: 'help faq research learn' },
  { emoji: '⚠️', name: 'Warning', category: 'Symbols & Vibes', keywords: 'caution alert important' },
];

export const COLLECTION_EMOJI_PRESETS: readonly string[] = [
  '📚',
  '🧠',
  '💻',
  '🛠️',
  '🌐',
  '🎨',
  '🎬',
  '🎵',
  '🎮',
  '📸',
  '📝',
  '💼',
  '🎓',
  '🔒',
  '🛡️',
  '🔑',
  '✈️',
  '🏠',
  '🍳',
  '💰',
  '🛒',
  '⭐',
  '❤️',
  '🔥',
  '⚡',
  '🧭',
  '🚀',
  '🧪',
  '📰',
  '🎧',
  '🏆',
  '🌱',
];

export type ParsedCollectionIcon =
  | { kind: 'lucide'; name: CollectionLucideIconKey }
  | { kind: 'emoji'; value: string };

const MAX_COLLECTION_ICON_LENGTH = 64;
const LUCIDE_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DISALLOWED_ICON_PATTERN = /(https?:|data:|javascript:|file:|[/\\<>])/i;
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export function isCollectionLucideIconKey(value: string): boolean {
  return LUCIDE_KEY_PATTERN.test(value) && value.length <= MAX_COLLECTION_ICON_LENGTH - COLLECTION_LUCIDE_ICON_PREFIX.length;
}

export function formatLucideCollectionIcon(key: string): string {
  return `${COLLECTION_LUCIDE_ICON_PREFIX}${key.trim().toLowerCase()}`;
}

export function normalizeHexColor(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!HEX_COLOR_PATTERN.test(trimmed)) return undefined;
  return trimmed.toLowerCase();
}

/**
 * Validates and normalizes a collection icon value for storage and sync.
 * Any kebab-case `lucide:<icon-name>` key (matching the full lucide-react
 * library) and short native Unicode emoji strings are allowed. External URLs
 * and markup are always rejected so collection icons stay 100% local and
 * zero-knowledge.
 */
export function normalizeCollectionIcon(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_COLLECTION_ICON_LENGTH) {
    return undefined;
  }

  if (trimmed.startsWith(COLLECTION_LUCIDE_ICON_PREFIX)) {
    const key = trimmed.slice(COLLECTION_LUCIDE_ICON_PREFIX.length).trim().toLowerCase();
    if (!isCollectionLucideIconKey(key)) return undefined;
    return `${COLLECTION_LUCIDE_ICON_PREFIX}${key}`;
  }

  if (DISALLOWED_ICON_PATTERN.test(trimmed)) {
    return undefined;
  }

  // Reject plain ASCII words/identifiers so only emoji or prefixed Lucide keys are stored.
  if (/^[a-z0-9_.:-]+$/i.test(trimmed)) {
    return undefined;
  }

  return trimmed;
}

export function parseCollectionIcon(raw?: string | null): ParsedCollectionIcon | null {
  const normalized = normalizeCollectionIcon(raw);
  if (!normalized) return null;

  if (normalized.startsWith(COLLECTION_LUCIDE_ICON_PREFIX)) {
    const key = normalized.slice(COLLECTION_LUCIDE_ICON_PREFIX.length);
    if (isCollectionLucideIconKey(key)) {
      return { kind: 'lucide', name: key };
    }
    return null;
  }

  return { kind: 'emoji', value: normalized };
}

/**
 * Returns a plain-text prefix suitable for native `<select><option>` labels.
 * Native options cannot render inline SVG components, so only emoji icons are prefixed.
 */
export function getCollectionSelectPrefix(raw?: string | null): string {
  const parsed = parseCollectionIcon(raw);
  return parsed?.kind === 'emoji' ? `${parsed.value} ` : '';
}

/**
 * Filters the emoji catalog locally by name, category, keywords, or glyph.
 */
export function searchCollectionEmojis(
  query: string,
  category?: CollectionEmojiCategory | 'All',
): CollectionEmojiEntry[] {
  const trimmed = query.trim().toLowerCase();
  const terms = trimmed ? trimmed.split(/\s+/) : [];

  return COLLECTION_EMOJI_CATALOG.filter((entry) => {
    if (category && category !== 'All' && entry.category !== category) {
      return false;
    }
    if (terms.length === 0) return true;
    const haystack = `${entry.name} ${entry.category} ${entry.keywords} ${entry.emoji}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
