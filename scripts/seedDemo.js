// Demo data for every module (local and staging only). Each step is safe to
// re-run: records are found by a natural key (name, code, title) and only
// missing ones are created. Activity (orders, subscriptions, tickets) is
// created once; run `npm run seed -- --fresh` to wipe test data and rebuild it.
//
// Every demo account is flagged isDemo, so notifications triggered here (or
// later from the consoles) reach the in-app inbox only, never SMS/WhatsApp/
// email/push: the 90000000xx numbers may belong to real people.

import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { env, rootDir } from "../src/config/env.js";
import { logger } from "../src/config/logger.js";
import { addIstDays, istDateKey, istDateTime } from "../src/common/time.js";
import { roleRepository } from "../src/modules/role/role.repository.js";
import { User } from "../src/modules/user/user.model.js";
import { Kitchen } from "../src/modules/kitchen/kitchen.model.js";
import * as catalog from "../src/modules/catalog/catalog.service.js";
import { KitchenCategory, KitchenCombo, KitchenDish, MasterCategory, MasterDish } from "../src/modules/catalog/catalog.model.js";
import * as slots from "../src/modules/subscription/slot.service.js";
import * as plans from "../src/modules/subscription/plan.service.js";
import { MealSelection, SubscriptionPlan, Subscription } from "../src/modules/subscription/subscription.model.js";
import { saveSelection } from "../src/modules/subscription/mealplan.service.js";
import * as subscriptions from "../src/modules/subscription/subscription.service.js";
import * as content from "../src/modules/content/content.service.js";
import { Banner, HomeTheme, OnboardingSlide } from "../src/modules/content/content.model.js";
import * as themesService from "../src/modules/content/theme.service.js";
import * as coupons from "../src/modules/coupon/coupon.service.js";
import { Coupon } from "../src/modules/coupon/coupon.model.js";
import * as billing from "../src/modules/billing/billing.service.js";
import { BillingEntity, Invoice } from "../src/modules/billing/billing.model.js";
import * as delivery from "../src/modules/delivery/delivery.service.js";
import { DeliveryProviderAccount } from "../src/modules/delivery/delivery.model.js";
import * as support from "../src/modules/support/support.service.js";
import { CannedReply, Faq, SupportTicket } from "../src/modules/support/support.model.js";
import * as rewards from "../src/modules/rewards/rewards.service.js";
import { Reward } from "../src/modules/rewards/rewards.model.js";
import * as segments from "../src/modules/engagement/segment.service.js";
import * as campaigns from "../src/modules/engagement/campaign.service.js";
import { Campaign } from "../src/modules/engagement/campaign.service.js";
import { ensureDefaultJourneys, Journey } from "../src/modules/engagement/journey.service.js";
import { computeTraits } from "../src/modules/engagement/traits.service.js";
import { Experiment, saveExperiment } from "../src/modules/experiment/experiment.service.js";
import * as addresses from "../src/modules/address/address.service.js";
import { Address } from "../src/modules/address/address.model.js";
import * as cart from "../src/modules/cart/cart.service.js";
import * as orders from "../src/modules/order/order.service.js";
import { Order } from "../src/modules/order/order.model.js";
import { invoiceOrder, onPaymentCaptured } from "../src/modules/payment/payment.service.js";
import { Payment, Refund } from "../src/modules/payment/payment.model.js";
import { rollupDay } from "../src/modules/analytics/analytics.service.js";
import { putFile, storageKey } from "../src/modules/upload/upload.service.js";

const DEMO_PHONE = /^90000000\d\d$/;

export const DEMO_STAFF = [
  { role: "ops_manager", name: "Arjun Menon", phone: "9000000003" },
  { role: "marketing_manager", name: "Sneha Kapoor", phone: "9000000004" },
  { role: "finance", name: "Vikram Iyer", phone: "9000000005" },
  { role: "support_agent", name: "Pooja Reddy", phone: "9000000006" },
  { role: "analyst", name: "Nikhil Jain", phone: "9000000007" },
];

// Customers near each kitchen (offsets in degrees from the kitchen pin, ~1 km).
const DEMO_CUSTOMERS = [
  { name: "Rahul Sharma", phone: "9000000031", kitchen: "Koramangala", at: [0.006, -0.004], house: "Flat 302, Lakeview Residency", street: "5th Cross, 6th Block", locality: "Koramangala", pincode: "560095", days: 58, orders: 12, plus: true },
  { name: "Priya Nair", phone: "9000000032", kitchen: "Koramangala", at: [-0.005, 0.006], house: "No. 14, 2nd Floor", street: "17th Main, 3rd Block", locality: "Koramangala", pincode: "560034", days: 52, orders: 9 },
  { name: "Aditya Verma", phone: "9000000033", kitchen: "Koramangala", at: [0.009, 0.003], house: "A-501, Prestige Acropolis", street: "Hosur Road", locality: "Adugodi", pincode: "560029", days: 41, orders: 7, plus: true },
  { name: "Kavya Menon", phone: "9000000034", kitchen: "Koramangala", at: [-0.008, -0.006], house: "House 22", street: "1st Cross, 8th Block", locality: "Koramangala", pincode: "560095", days: 33, orders: 5, lastOrderDaysAgo: 18 },
  { name: "Rohan Gupta", phone: "9000000035", kitchen: "Koramangala", at: [0.002, 0.011], house: "B-104, Salarpuria Serenity", street: "Sarjapur Road", locality: "HSR Layout", pincode: "560102", days: 26, orders: 4 },
  { name: "Ananya Singh", phone: "9000000036", kitchen: "Koramangala", at: [0.011, -0.009], house: "3rd Floor, WeWork Galaxy", street: "Residency Road", locality: "Koramangala", pincode: "560034", days: 40, orders: 2, label: "work", lastOrderDaysAgo: 22 },
  { name: "Siddharth Rao", phone: "9000000037", kitchen: "Indiranagar", at: [0.004, -0.005], house: "No. 7, Garden Villa", street: "12th Main, HAL 2nd Stage", locality: "Indiranagar", pincode: "560038", days: 45, orders: 8, plus: true },
  { name: "Neha Joshi", phone: "9000000038", kitchen: "Indiranagar", at: [-0.006, 0.004], house: "Flat 11, Silver Oaks", street: "CMH Road", locality: "Indiranagar", pincode: "560038", days: 29, orders: 5 },
  { name: "Karthik Subramanian", phone: "9000000039", kitchen: "Indiranagar", at: [0.007, 0.007], house: "C-202, Embassy Habitat", street: "Old Airport Road", locality: "Domlur", pincode: "560071", days: 12, orders: 2 },
  { name: "Divya Pillai", phone: "9000000040", kitchen: "Indiranagar", at: [-0.003, -0.008], house: "No. 31", street: "6th Cross, Defence Colony", locality: "Indiranagar", pincode: "560038", days: 4, orders: 0 },
];

// ------------------------------------------------------------------ images

// Images come from the customer app (MealJi/src), so the seeded data looks
// exactly like the app's design. They are uploaded once to storage (S3 under
// S3_KEY_PREFIX, or ./uploads locally) at seed/<file> and reused afterwards.
const APP_SRC = path.resolve(rootDir, "..", "MealJi", "src");
const SEED_ASSETS = path.join(rootDir, "scripts", "seed-assets");
const imageSource = (file) => (file.startsWith("seed-assets:") ? path.join(SEED_ASSETS, file.slice("seed-assets:".length)) : path.join(APP_SRC, file));
const MENU = "design/assets/menu-v4";
const IMAGE_FILES = {
  // Dishes
  butterChickenBowl: `${MENU}/butter-chicken-bowl.jpg`,
  butterChickenDark: `${MENU}/butter-chicken-dark.jpg`,
  paneerBao: `${MENU}/paneer-bao.jpg`,
  dalRamen: `${MENU}/dal-ramen.jpg`,
  tikkaWrap: `${MENU}/tikka-wrap.jpg`,
  biryaniArancini: `${MENU}/biryani-arancini.jpg`,
  masalaFries: `${MENU}/masala-fries.jpg`,
  cauliflowerBowl: `${MENU}/cauliflower-bowl.jpg`,
  gulabCheesecake: `${MENU}/gulab-cheesecake.jpg`,
  kulfiShake: `${MENU}/kulfi-shake.jpg`,
  mealJiMeal: `${MENU}/meal-ji-meal.jpg`,
  paneerTikkaMasala: `${MENU}/paneer-tikka-masala.jpg`,
  chickenBiryani: `${MENU}/chicken-biryani.jpg`,
  muttonBiryani: `${MENU}/mutton-biryani.jpg`,
  paneerBiryani: `${MENU}/paneer-biryani.jpg`,
  eggBiryani: `${MENU}/egg-biryani.jpg`,
  butterNaan: `${MENU}/butter-naan.jpg`,
  garlicNaan: `${MENU}/rewards-garlic-naan.jpg`,
  jeeraRice: `${MENU}/jeera-rice.jpg`,
  coldDrink: `${MENU}/cold-drink.jpg`,
  coldCoffee: `${MENU}/rewards-cold-coffee.jpg`,
  chocolateCake: `${MENU}/chocolate-cake.jpg`,
  masalaPapad: `${MENU}/masala-papad.jpg`,
  gulabJamun: `${MENU}/rewards-gulab-jamun.jpg`,
  rewardsButterChicken: `${MENU}/rewards-butter-chicken.jpg`,
  // Combos
  comboSpread: `${MENU}/combo-spread.jpg`,
  completeMeal: `${MENU}/complete-meal.jpg`,
  mealWrapSolo: `${MENU}/meal-wrap-solo.jpg`,
  mealSharingPlate: `${MENU}/meal-sharing-plate.jpg`,
  mealBaoBowl: `${MENU}/meal-bao-bowl.jpg`,
  // Heroes, banners and the kitchen
  heroChickenBiryani: `${MENU}/hero-chicken-biryani.jpg`,
  heroButterChicken: `${MENU}/hero-butter-chicken.jpg`,
  heroButterChickenRice: `${MENU}/hero-butter-chicken-rice.jpg`,
  heroKitchenChef: `${MENU}/hero-kitchen-chef.jpg`,
  mealsHeroKitchen: `${MENU}/meals-hero-kitchen.jpg`,
  kitchenFlame: `${MENU}/kitchen-flame.jpg`,
  kitchenPrep: `${MENU}/kitchen-prep.jpg`,
  kitchenFresh: `${MENU}/kitchen-fresh.jpg`,
  liveKitchenChef: `${MENU}/live-kitchen-chef-3d.jpg`,
  dealsGiftbox: `${MENU}/deals-giftbox.webp`,
  dealsScooter: `${MENU}/deals-scooter.webp`,
  dealsChefKiss: `${MENU}/deals-chef-kiss.webp`,
  rewardsChefGift: `${MENU}/rewards-chef-gift.webp`,
  profileAvatar: `${MENU}/profile-avatar.jpg`,
  promoTaco: "assets/images/taco 1.png",
  promoSushi: "assets/images/sushi caviar 1.png",
  headerIndigo: "assets/images/top-indigo-section.png",
  // Seasonal header art (drawn for the seed; not in the app).
  halloweenPumpkin: "seed-assets:halloween-pumpkin.png",
  halloweenGhost: "seed-assets:halloween-ghost.png",
  diwaliDiya: "seed-assets:diwali-diya.png",
  diwaliGift: "seed-assets:diwali-gift.png",
  mealCombos: "assets/images/Meal combos.png",
  // Home features row icons (the app draws these images, not icon names).
  featureFastDelivery: "assets/icons/Icon copy 2.png",
  featureFreshIngredients: "assets/icons/Icon (2).png",
  featureHygienicKitchen: "assets/icons/Icon (1).png",
  howWeCook: "assets/images/Frame copy.png",
  onboardMenu: "assets/images/onboard2.png",
  onboardFresh: "assets/images/onboard3.png",
  mascot: "design/assets/brand-official/mascot-1024.png",
  logo: "design/assets/brand-official/logo-full.png",
};
const CONTENT_TYPES = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const fileSlug = (file) => path.basename(file).toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/-+/g, "-");

// Where the seed images are already published (same file names as below).
// Used whenever this machine cannot upload them itself: no S3 in .env, or no
// MealJi app folder next to the API. Local ./uploads URLs are never used for
// seed images, because phones and other machines cannot reach localhost.
const HOSTED_SEED_IMAGES = env.seedImageBaseUrl;

/** Returns name → URL for every seed image, uploading them first when this machine can. */
async function seedImages() {
  const urls = {};
  const canUpload = env.storageDriver === "s3" && fs.existsSync(APP_SRC);
  for (const [name, file] of Object.entries(IMAGE_FILES)) {
    const source = imageSource(file);
    if (canUpload && fs.existsSync(source)) {
      const type = CONTENT_TYPES[path.extname(source).toLowerCase()];
      urls[name] = await putFile(storageKey(`seed/${fileSlug(file.replace(/^seed-assets:/, ""))}`), fs.readFileSync(source), type);
    } else {
      urls[name] = `${HOSTED_SEED_IMAGES}/${fileSlug(file.replace(/^seed-assets:/, ""))}`;
    }
  }
  // One request proves the images can actually be loaded from here.
  const probe = await fetch(urls.butterChickenBowl, { method: "HEAD" }).then((res) => res.status, () => "unreachable");
  if (probe !== 200) logger.warn({ url: urls.butterChickenBowl, status: probe }, "Seed images are not loading from this URL; check SEED_IMAGE_BASE_URL or S3/CDN settings");
  logger.info({ images: Object.keys(urls).length, source: canUpload ? "uploaded to this storage" : HOSTED_SEED_IMAGES }, "Seed images ready");
  return urls;
}

// ------------------------------------------------------------------ menu (from the customer app)

// Today's Menu on the app's home shows Paneer, Daal and Roti first. `icon` is the
// app's icon name on the Menu tabs (Biryani utensils, Meals gift, Curries fire,
// Snacks sparkles, Beverages clock, Desserts heart).
const MASTER_CATEGORIES = [
  { name: "Paneer", subtitle: "Paneer, every way you like it", image: "paneerBao", icon: "leaf", sortOrder: 0 },
  { name: "Daal & Curries", subtitle: "Slow-simmered comfort", image: "dalRamen", icon: "fire", sortOrder: 1 },
  { name: "Roti & Rice", subtitle: "Fresh off the tawa", image: "butterNaan", icon: "food", sortOrder: 2 },
  { name: "Meal Ji Meals", subtitle: "The complete feast", image: "mealJiMeal", icon: "gift", sortOrder: 3 },
  { name: "Signature Bowls", subtitle: "Our chef's signature bowls", image: "butterChickenBowl", icon: "star", sortOrder: 4 },
  { name: "Biryani", subtitle: "Aromatic. Authentic. Always a good idea.", image: "chickenBiryani", icon: "utensils", sortOrder: 5 },
  { name: "Small Bites", subtitle: "Bao, wraps and street snacks", image: "biryaniArancini", icon: "sparkles", sortOrder: 6 },
  { name: "Desserts & Shakes", subtitle: "Something sweet", image: "gulabCheesecake", icon: "heart", sortOrder: 7 },
  { name: "Drinks", subtitle: "Chilled and refreshing", image: "coldDrink", icon: "clock", sortOrder: 8 },
];

const RICE_PORTION = { name: "Choose Rice Portion", minSelect: 1, maxSelect: 1, options: [{ name: "Regular Jeera Rice" }, { name: "Extra Butter Jeera Rice", pricePaise: 4000 }, { name: "Fragrant Biryani Rice", pricePaise: 6000 }] };
const ADD_SIDE = { name: "Add a Side", minSelect: 0, maxSelect: 3, options: [{ name: "Crispy Masala Papad", pricePaise: 3900 }, { name: "Butter Garlic Naan (1 pc)", pricePaise: 6500 }, { name: "Cold Badam Drink", pricePaise: 7900 }] };
const EXTRA_DIP = { name: "Extra Dip", minSelect: 0, maxSelect: 2, options: [{ name: "Smoked Chilli Mayo", pricePaise: 2900 }, { name: "Pudina Chutney", pricePaise: 1900 }] };
const CHOOSE_BOWL = { name: "Choose your bowl", minSelect: 1, maxSelect: 1, options: [{ name: "Butter Chicken Bowl", isVeg: false }, { name: "Paneer Tikka Bowl" }] };

// [category, name, pricePaise, veg, image, extra fields]. The first ten are the app's own menu (menuData.ts).
const MASTER_DISHES = [
  ["Signature Bowls", "Butter Chicken Bowl", 34900, false, "butterChickenBowl", { originalPricePaise: 39900, badge: "Chef’s Kiss", description: "24-hr simmered makhani sauce, tender boneless chicken, fragrant cumin jeera rice.", story: "Chef Mujahid’s signature bowl, cooked over low flame with house-ground cardamom & churned cream.", calories: 620, spicyLevel: 1, preparationMinutes: 20, tags: ["bowl", "chicken", "bestseller"], cuisine: "North Indian", customizationGroups: [RICE_PORTION, ADD_SIDE] }],
  ["Paneer", "Paneer Bao (3 pcs)", 28900, true, "paneerBao", { originalPricePaise: 32900, badge: "Most Loved", description: "Puffy steamed bao buns stuffed with smoky clay-oven paneer, pickled onions & fresh mint mayo.", story: "East Asian technique meets Old Delhi tandoor mastery. Fluffy, spicy, tangy in every bite.", calories: 480, spicyLevel: 2, preparationMinutes: 15, tags: ["bao", "paneer", "bestseller"], cuisine: "Indo-Asian", customizationGroups: [EXTRA_DIP] }],
  ["Daal & Curries", "Dal Ramen", 29900, true, "dalRamen", { badge: "Trending", description: "Black dal simmered for 18 hours transformed into a rich velvety broth with handmade noodles & burnt garlic oil.", story: "An Indian food-lover’s ultimate comfort bowl. Deep, aromatic, finished with cilantro & butter swirls.", calories: 550, spicyLevel: 1, preparationMinutes: 18, tags: ["dal", "bowl", "noodles"], cuisine: "Indo-Asian" }],
  ["Small Bites", "Chicken Tikka Wrap", 27900, false, "tikkaWrap", { description: "Charcoal grilled chicken basted in mustard oil, wrapped in thin roomali with roasted peppers.", story: "Wrapped fresh off the tawa, served with charred green chilli dip.", calories: 510, spicyLevel: 2, preparationMinutes: 12, tags: ["wrap", "chicken"], cuisine: "North Indian" }],
  ["Small Bites", "Biryani Arancini (4 pcs)", 24900, true, "biryaniArancini", { description: "Golden spiced biryani croquettes with melted aged mozzarella centers & fiery salan glaze.", story: "Crisp outside, molten cheesy center bursting with saffron spices.", calories: 440, spicyLevel: 1, preparationMinutes: 14, tags: ["snack", "biryani"], cuisine: "Fusion" }],
  ["Meal Ji Meals", "The Meal Ji Meal (Signature)", 49900, false, "mealJiMeal", { originalPricePaise: 59900, badge: "Best Value", description: "The complete feast: Choice of Butter Chicken/Paneer Bowl + Masala Fries + Kulfi Shake + Garlic Naan.", story: "Designed for the hungriest. Everything you love about Meal Ji in one box.", calories: 950, preparationMinutes: 25, tags: ["meal", "signature", "bestseller"], cuisine: "North Indian", customizationGroups: [CHOOSE_BOWL] }],
  ["Signature Bowls", "Tandoori Cauliflower Bowl", 29900, true, "cauliflowerBowl", { description: "Whole spiced roasted florets on spiced quinoa pilaf with garlic labneh & pomegranate seeds.", story: "Wholesome, vibrant, gluten-friendly with immense smoky depth.", calories: 410, spicyLevel: 1, preparationMinutes: 18, tags: ["bowl", "healthy"], cuisine: "Modern Indian" }],
  ["Small Bites", "Masala Gunpowder Fries", 16900, true, "masalaFries", { description: "Hand-cut russet potatoes dusted with South Indian gunpowder spice and curry leaf salt.", story: "Crunchy hot fries that never stay in the box for long.", calories: 340, spicyLevel: 1, preparationMinutes: 10, tags: ["snack", "fries"], cuisine: "South Indian" }],
  ["Desserts & Shakes", "Gulab Cheesecake", 21900, true, "gulabCheesecake", { badge: "Must Try", description: "Velvety New York style cheesecake studded with miniature warm gulab jamuns & saffron glaze.", story: "The dessert that broke the internet. Sweet, decadent and unforgettable.", calories: 380, preparationMinutes: 5, tags: ["dessert", "bestseller"], cuisine: "Fusion" }],
  ["Desserts & Shakes", "Royal Kulfi Shake", 18900, true, "kulfiShake", { description: "Chilled thick shake spun with malai kulfi, toasted Iranian pistachios and green cardamom.", story: "Pure liquid gold served ice cold.", calories: 320, preparationMinutes: 8, tags: ["shake", "drink"], cuisine: "Indian" }],
  ["Paneer", "Paneer Tikka Masala", 29900, true, "paneerTikkaMasala", { description: "Char-grilled paneer tikka in a smoky onion-tomato masala with kasuri methi.", calories: 520, spicyLevel: 2, preparationMinutes: 18, tags: ["paneer", "curry"], cuisine: "North Indian" }],
  ["Daal & Curries", "Butter Chicken", 32900, false, "butterChickenDark", { description: "Our 24-hour makhani with tandoori chicken. Real butter, no cornstarch, no fillers.", calories: 580, spicyLevel: 1, preparationMinutes: 18, tags: ["chicken", "curry"], cuisine: "North Indian" }],
  ["Biryani", "Chicken Biryani", 32900, false, "chickenBiryani", { badge: "Signature", description: "Our signature dum biryani: aged basmati, bone-in chicken, saffron and fried onions. With salan and raita.", calories: 780, spicyLevel: 2, preparationMinutes: 22, tags: ["biryani", "chicken", "bestseller"], cuisine: "Hyderabadi" }],
  ["Biryani", "Mutton Biryani", 39900, false, "muttonBiryani", { description: "Tender mutton slow-cooked on dum with whole spices and aged basmati.", calories: 850, spicyLevel: 2, preparationMinutes: 25, tags: ["biryani", "mutton"], cuisine: "Hyderabadi" }],
  ["Biryani", "Paneer Biryani", 29900, true, "paneerBiryani", { description: "Paneer tikka layered with saffron basmati and mint.", calories: 690, spicyLevel: 1, preparationMinutes: 20, tags: ["biryani", "paneer"], cuisine: "Hyderabadi" }],
  ["Biryani", "Egg Biryani", 26900, false, "eggBiryani", { description: "Masala-roasted eggs on fragrant dum biryani rice.", calories: 640, spicyLevel: 2, preparationMinutes: 18, tags: ["biryani", "egg"], cuisine: "Hyderabadi" }],
  ["Roti & Rice", "Butter Naan", 5900, true, "butterNaan", { description: "Soft tandoor naan brushed with butter.", calories: 260, preparationMinutes: 6, tags: ["naan", "bread"], cuisine: "North Indian" }],
  ["Roti & Rice", "Garlic Naan", 6900, true, "garlicNaan", { description: "Naan topped with burnt garlic and coriander.", calories: 280, preparationMinutes: 6, tags: ["naan", "bread"], cuisine: "North Indian" }],
  ["Roti & Rice", "Jeera Rice", 14900, true, "jeeraRice", { description: "Aged basmati tossed with cumin and ghee.", calories: 310, preparationMinutes: 8, tags: ["rice"], cuisine: "North Indian" }],
  ["Small Bites", "Masala Papad", 7900, true, "masalaPapad", { description: "Crisp papad topped with onion, tomato and chaat masala.", calories: 120, preparationMinutes: 4, tags: ["snack"], cuisine: "North Indian" }],
  ["Desserts & Shakes", "Chocolate Truffle Cake", 19900, true, "chocolateCake", { description: "Rich dark chocolate truffle slice.", calories: 420, preparationMinutes: 3, tags: ["dessert", "cake"], cuisine: "Bakery" }],
  ["Desserts & Shakes", "Gulab Jamun (2 pcs)", 9900, true, "gulabJamun", { description: "Warm khoya gulab jamuns in cardamom syrup.", calories: 300, preparationMinutes: 3, tags: ["dessert"], cuisine: "North Indian" }],
  ["Drinks", "Chilled Soft Drink", 5900, true, "coldDrink", { description: "Ice-cold fizzy drink (300 ml).", calories: 140, preparationMinutes: 1, tags: ["drink", "cold"], cuisine: "Beverages" }],
  ["Drinks", "Cold Coffee", 14900, true, "coldCoffee", { description: "Thick cold coffee blended with vanilla ice cream.", calories: 260, preparationMinutes: 5, tags: ["drink", "coffee"], cuisine: "Beverages" }],
];

// Dish detail extras from the app's Dish detail screen: portion cards, “Make it a
// meal” and the feature badges (Fresh Ingredients / Slow Cooked / Halal Certified).
const DISH_DETAILS = {
  "Butter Chicken Bowl": {
    highlights: ["Fresh Ingredients", "Slow Cooked", "Halal Certified"],
    portions: [
      { portionId: "regular", label: "Regular", serves: "Serves 1", pricePaise: 34900, isDefault: true },
      { portionId: "large", label: "Large", serves: "Serves 2", pricePaise: 59900, isDefault: false },
      { portionId: "family", label: "Family Pack", serves: "Serves 3-4", pricePaise: 99900, isDefault: false },
    ],
    mealUpgrade: { label: "Complete Meal", description: "Butter Naan + Chilled Soft Drink", pricePaise: 9900, originalPricePaise: 11800, image: "completeMeal" },
  },
  "Chicken Biryani": { highlights: ["Fresh Ingredients", "Slow Cooked", "Halal Certified"] },
  "Paneer Bao (3 pcs)": { highlights: ["Fresh Ingredients", "Handmade"] },
};

// A mix of availability rules so the app can be tested on every case (same for
// both kitchens). Slot hours: breakfast 7–11 am, lunch 11 am–4 pm, snacks 4–7 pm,
// dinner 7–11:30 pm. Days: 0 = Sunday … 6 = Saturday. Dishes not listed: always.
const DISH_AVAILABILITY = {
  // Always available (no slot, every day)
  "Masala Papad": {}, "Butter Naan": {}, "Garlic Naan": {}, "Chilled Soft Drink": {}, "Cold Coffee": {}, "Gulab Jamun (2 pcs)": {}, "Chocolate Truffle Cake": {}, "Royal Kulfi Shake": {},
  // One slot
  "Paneer Bao (3 pcs)": { slots: ["breakfast"] },
  "Jeera Rice": { slots: ["lunch"] },
  "Dal Ramen": { slots: ["lunch"] },
  "Mutton Biryani": { slots: ["dinner"] },
  "Masala Gunpowder Fries": { slots: ["snacks"] },
  "Biryani Arancini (4 pcs)": { slots: ["snacks"] },
  // Two slots
  "Chicken Tikka Wrap": { slots: ["breakfast", "snacks"] },
  "Butter Chicken": { slots: ["lunch", "dinner"] },
  "Paneer Tikka Masala": { slots: ["lunch", "dinner"] },
  "Chicken Biryani": { slots: ["lunch", "dinner"] },
  "Paneer Biryani": { slots: ["lunch", "dinner"] },
  "Butter Chicken Bowl": { slots: ["lunch", "dinner"] },
  "The Meal Ji Meal (Signature)": { slots: ["lunch", "dinner"] },
  // Weekends only (“not_today” on weekdays)
  "Egg Biryani": { slots: ["lunch", "dinner"], days: [0, 6] },
  // Limited stock: “Only N left”, then “Sold out for today”
  "Gulab Cheesecake": { dailyStockLimit: 5 },
  // Switched off by the kitchen: “Currently unavailable”
  "Tandoori Cauliflower Bowl": { off: true },
};

/** Applies DISH_AVAILABILITY to the demo kitchens' dishes (last seed step). */
async function seedDishAvailability(kitchens) {
  let changed = 0;
  for (const kitchen of Object.values(kitchens)) {
    for (const [name, rule] of Object.entries(DISH_AVAILABILITY)) {
      const result = await KitchenDish.updateMany({ kitchen: kitchen._id, name }, { $set: {
        availableSlots: rule.slots || [],
        availableDays: rule.days || [],
        dailyStockLimit: rule.dailyStockLimit || 0,
        stock: { date: null, sold: 0 },
        isAvailable: !rule.off,
      } });
      changed += result.modifiedCount;
    }
    await catalog.invalidateMenu(String(kitchen._id), "dish");
  }
  return changed;
}

const BESTSELLERS = ["Butter Chicken Bowl", "Paneer Bao (3 pcs)", "The Meal Ji Meal (Signature)", "Chicken Biryani", "Gulab Cheesecake"];

const KITCHEN_SETUP = {
  Koramangala: {
    skip: [],
    combos: [
      { title: "Biryani Feast for 4", subtitle: "2 chicken, 1 mutton and 1 paneer biryani", image: "comboSpread", items: [["Chicken Biryani", 2], ["Mutton Biryani", 1], ["Paneer Biryani", 1]], pricePaise: 119900, originalPricePaise: 135600, isSignature: true, serves: 4, badge: "Party pack" },
      { title: "Sharing Platter for 2", subtitle: "2 butter chicken bowls, arancini and cheesecake", image: "mealSharingPlate", items: [["Butter Chicken Bowl", 2], ["Biryani Arancini (4 pcs)", 1], ["Gulab Cheesecake", 1]], pricePaise: 99900, originalPricePaise: 116600, isSignature: true, serves: 2, badge: "Chef's pick" },
      { title: "Complete Meal", subtitle: "Butter chicken, garlic naan, jeera rice and gulab jamun", image: "completeMeal", items: [["Butter Chicken", 1], ["Garlic Naan", 1], ["Jeera Rice", 1], ["Gulab Jamun (2 pcs)", 1]], pricePaise: 54900, originalPricePaise: 64600 },
      { title: "Bao & Bowl", subtitle: "Paneer bao with a dal ramen", image: "mealBaoBowl", items: [["Paneer Bao (3 pcs)", 1], ["Dal Ramen", 1]], pricePaise: 44900, originalPricePaise: 58800, badge: "BESTSELLER" },
      { title: "Solo Wrap Meal", subtitle: "Chicken tikka wrap, gunpowder fries and a drink", image: "mealWrapSolo", items: [["Chicken Tikka Wrap", 1], ["Masala Gunpowder Fries", 1], ["Chilled Soft Drink", 1]], pricePaise: 44900, originalPricePaise: 50700 },
    ],
    about: {
      chefName: "Chef Mujahid Khan", title: "The man behind the flame", tagline: "FOUNDED 2024 • GREATER NOIDA",
      quote: "We cook Indian food the way it was meant to be: unapologetic, slow-simmered, and full of soul.",
      story: "Meal Ji started from a simple frustration: why does delivery Indian food always feel like heavy restaurant leftovers? Where was the crackling tandoor smoke, the silky fresh makhani, and the crispy gunpowder spice that you crave on a late Friday night?\n\nWe built Meal Ji not as a massive marketplace with 50 mediocre cuisines, but as a single dedicated culinary studio where every single sauce is cooked from scratch daily with fresh whole spices.",
      standardTitle: "The Meal Ji Standard",
      pillars: [
        { icon: "fire", title: "24-Hour Makhani Simmer", description: "No cornstarch, no fillers. Real butter, ripe tomatoes & whole green cardamom." },
        { icon: "utensils", title: "Handmade Baos & Breads", description: "Puffed to order off our iron tawa and steam baskets. Never reheated." },
        { icon: "leaf", title: "Zero Preservatives", description: "Clean eating you can enjoy 4 times a week without feeling sluggish." },
      ],
      ctaLabel: "Taste the Menu", ctaDeepLink: "mealji://menu",
      image: "mealsHeroKitchen", gallery: ["heroKitchenChef", "kitchenFlame", "kitchenPrep", "kitchenFresh"],
    },
    hours: { opensAt: "08:00", closesAt: "23:00", open24Hours: true }, // takes orders round the clock (test any time)
  },
  Indiranagar: {
    skip: ["Mutton Biryani", "Egg Biryani"],
    combos: [
      { title: "Bao & Bowl", subtitle: "Paneer bao with a dal ramen", image: "mealBaoBowl", items: [["Paneer Bao (3 pcs)", 1], ["Dal Ramen", 1]], pricePaise: 49900, originalPricePaise: 58800, isSignature: true },
      { title: "Solo Wrap Meal", subtitle: "Chicken tikka wrap, gunpowder fries and a drink", image: "mealWrapSolo", items: [["Chicken Tikka Wrap", 1], ["Masala Gunpowder Fries", 1], ["Chilled Soft Drink", 1]], pricePaise: 44900, originalPricePaise: 50700 },
    ],
    about: {
      chefName: "Chef Meera Shah", title: "Same kitchen, same love", tagline: "INDIRANAGAR • BENGALURU",
      quote: "Same recipes, same standard, cooked fresh for your neighbourhood.",
      story: "Meera runs the Indiranagar kitchen with the same Meal Ji recipes: the 24-hour makhani, hand-made baos and breads, and nothing reheated.\n\nEvery order is cooked and packed by the same small team.",
      standardTitle: "The Meal Ji Standard",
      pillars: [
        { icon: "fire", title: "24-Hour Makhani Simmer", description: "No cornstarch, no fillers. Real butter, ripe tomatoes & whole green cardamom." },
        { icon: "utensils", title: "Handmade Baos & Breads", description: "Puffed to order off our iron tawa and steam baskets. Never reheated." },
        { icon: "leaf", title: "Zero Preservatives", description: "Clean eating you can enjoy 4 times a week without feeling sluggish." },
      ],
      ctaLabel: "Taste the Menu", ctaDeepLink: "mealji://menu",
      image: "liveKitchenChef", gallery: ["kitchenPrep", "kitchenFresh"],
    },
    hours: { opensAt: "08:00", closesAt: "23:00", open24Hours: false }, // normal hours: closed 11 pm–8 am (test "kitchen closed")
  },
};

// ------------------------------------------------------------------ helpers

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const minutes = (n) => n * 60_000;
const kitchenKey = (kitchen) => (kitchen.name.includes("Indiranagar") ? "Indiranagar" : "Koramangala");

async function demoKitchens() {
  const rows = await Kitchen.find({ phoneNumber: { $in: ["9000000011", "9000000021"] } });
  return Object.fromEntries(rows.map((kitchen) => [kitchenKey(kitchen), kitchen]));
}

// ------------------------------------------------------------------ fresh

// Collections cleared by --fresh. Settings, roles, permissions, audit history,
// kitchens and accounts are kept.
const WIPE = [
  "orders", "payments", "refunds", "invoices", "deliveryjobs", "carts", "couponredemptions", "coupons",
  "subscriptions", "mealselections", "subscriptionplans", "slotmenus", "mealslots",
  "kitchendishes", "kitchencategories", "kitchencombos", "menuchangerequests", "masterdishes", "mastercategories",
  "banners", "onboardingslides", "homethemes", "supporttickets", "ticketmessages", "faqs", "cannedreplies",
  "notifications", "messagelogs", "analyticsevents", "metricsdailies", "campaigns", "campaignrecipients",
  "inappmessages", "inappimpressions", "experiments", "journeyenrollments", "segments", "userstats",
  "rewards", "rewardtransactions", "rewardredemptions", "referrals", "favorites", "searchlogs", "demandlogs",
  "reportjobs", "savedpaymentmethods", "outboxevents", "processedevents", "counters", "billingentities", "webhookevents",
];

export async function wipeTestData() {
  const db = mongoose.connection.db;
  const dir = path.resolve(".seed-backups", new Date().toISOString().replace(/[:.]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const existing = new Set((await db.listCollections().toArray()).map((item) => item.name));
  for (const name of WIPE) {
    if (!existing.has(name)) continue;
    const rows = await db.collection(name).find().toArray();
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(rows));
    await db.collection(name).deleteMany({});
  }
  // Journeys: drop test journeys; the built-in ones are recreated (switched off).
  await Journey.deleteMany({ key: { $regex: /^e2e_/ } });
  // Test-only accounts made by the end-to-end runs.
  await User.deleteMany({ name: { $regex: /^(friend test|e2e)/i } });
  const demoIds = (await User.find({ phoneNumber: DEMO_PHONE }).select("_id").lean()).map((user) => user._id);
  await Address.deleteMany({ user: { $in: demoIds } });
  await User.updateMany({ _id: { $in: demoIds } }, { $set: { pointsBalance: 0, lifetimePoints: 0, tier: null, referredBy: null, subscription: {}, birthdayRewardYear: null } });
  for (const kitchen of await Kitchen.find()) await catalog.invalidateMenu(kitchen._id, "seed").catch(() => {});
  await content.invalidateContent().catch(() => {});
  logger.info({ backup: dir }, "Test data cleared (backup written)");
}

// ------------------------------------------------------------------ accounts

async function seedAccounts() {
  for (const account of [...DEMO_STAFF, ...DEMO_CUSTOMERS.map((item) => ({ ...item, role: "user" }))]) {
    if (await User.exists({ countryCode: "+91", phoneNumber: account.phone })) continue;
    const role = await roleRepository.findBySlug(account.role);
    const createdAt = account.days ? new Date(Date.now() - account.days * 86_400_000) : new Date();
    const user = await User.create({ name: account.name, countryCode: "+91", phoneNumber: account.phone, role: role._id, isActive: true, isNumberVerified: true, isDemo: true });
    if (account.days) await User.collection.updateOne({ _id: user._id }, { $set: { createdAt } });
  }
  // Older demo accounts (Phase 0 seed) get the flag too.
  await User.updateMany({ phoneNumber: DEMO_PHONE }, { $set: { isDemo: true } });
  for (const account of DEMO_CUSTOMERS) {
    if (account.days) await User.collection.updateOne({ phoneNumber: account.phone, createdAt: { $gt: new Date(Date.now() - account.days * 86_400_000 + 86_400_000) } }, { $set: { createdAt: new Date(Date.now() - account.days * 86_400_000) } });
  }
}

// ------------------------------------------------------------------ catalog

async function seedCatalog(kitchens, img) {
  const masterCategories = {};
  for (const { image, ...category } of MASTER_CATEGORIES) {
    const data = { ...category, imageUrl: img[image] || null };
    const found = await MasterCategory.findOne({ name: category.name }).lean();
    masterCategories[category.name] = found ? (await catalog.saveMasterCategory(String(found._id), data)).categoryId : (await catalog.saveMasterCategory(null, data)).categoryId;
  }
  const masterIds = {};
  const extras = new Map();
  for (const [categoryName, name, pricePaise, isVeg, image, { originalPricePaise, ...extra }] of MASTER_DISHES) {
    // Badge and prep time live on kitchen dishes only (the master library has no such fields).
    extras.set(name, { originalPricePaise: originalPricePaise ?? null, image, badge: extra.badge ?? null, preparationMinutes: extra.preparationMinutes ?? null });
    const data = { name, isVeg, suggestedPricePaise: pricePaise, categoryId: masterCategories[categoryName], servesCount: 1, images: img[image] ? [img[image]] : [], ...extra };
    const found = await MasterDish.findOne({ name }).lean();
    masterIds[name] = found ? (await catalog.saveMasterDish(String(found._id), data)).masterDishId : (await catalog.saveMasterDish(null, data)).masterDishId;
  }

  for (const [key, kitchen] of Object.entries(kitchens)) {
    const setup = KITCHEN_SETUP[key];
    const kitchenId = kitchen._id;
    for (const { image, ...category } of MASTER_CATEGORIES) {
      let row = await KitchenCategory.findOne({ kitchen: kitchenId, name: category.name }).lean();
      if (!row) row = { _id: (await catalog.createCategory(kitchenId, { ...category, imageUrl: img[image] || null })).categoryId };
      else await KitchenCategory.updateOne({ _id: row._id }, { $set: { imageUrl: img[image] || null, sortOrder: category.sortOrder, subtitle: category.subtitle, icon: category.icon } });
      const wanted = MASTER_DISHES.filter(([categoryName, name]) => categoryName === category.name && !setup.skip.includes(name)).map(([, name]) => masterIds[name]);
      if (wanted.length) {
        const missing = [];
        for (const id of wanted) if (!(await KitchenDish.exists({ kitchen: kitchenId, masterDish: id }))) missing.push(id);
        if (missing.length) await catalog.importMasterDishes(kitchenId, { masterDishIds: missing, categoryId: String(row._id) }, { platform: true });
      }
    }
    // Slots, bestsellers, MRP and the app's photo on every dish.
    const dishes = await KitchenDish.find({ kitchen: kitchenId }).lean();
    const byName = new Map(dishes.map((dish) => [dish.name, dish]));
    for (const dish of dishes) {
      const extra = extras.get(dish.name) || {};
      await KitchenDish.updateOne({ _id: dish._id }, { $set: {
        // All-day while the demo orders are placed; the test mix (DISH_AVAILABILITY) is applied at the end.
        availableSlots: [],
        availableDays: [],
        dailyStockLimit: 0,
        isAvailable: true,
        isBestseller: BESTSELLERS.includes(dish.name),
        originalPricePaise: extra.originalPricePaise ?? null,
        badge: extra.badge ?? null,
        preparationMinutes: extra.preparationMinutes ?? null,
        ...(img[extra.image] ? { images: [img[extra.image]] } : {}),
      } });
      const detail = DISH_DETAILS[dish.name];
      if (detail) {
        const { image, ...upgrade } = detail.mealUpgrade || {};
        await KitchenDish.updateOne({ _id: dish._id }, { $set: {
          highlights: detail.highlights || [],
          ...(detail.portions ? { portions: detail.portions } : {}),
          ...(detail.mealUpgrade ? { mealUpgrade: { ...upgrade, imageUrl: img[image] || null } } : {}),
        } });
      }
    }
    for (const { image, ...combo } of setup.combos) {
      const data = { ...combo, imageUrl: img[image] || null, items: combo.items.map(([name, qty]) => ({ dishId: String(byName.get(name)._id), qty })) };
      const found = await KitchenCombo.findOne({ kitchen: kitchenId, title: combo.title }).lean();
      if (found) await KitchenCombo.updateOne({ _id: found._id }, { $set: { imageUrl: data.imageUrl, pricePaise: data.pricePaise, originalPricePaise: data.originalPricePaise ?? null, badge: data.badge ?? null, serves: data.serves || 1 } });
      else await catalog.createCombo(kitchenId, data, { platform: true });
    }
    await catalog.invalidateMenu(kitchenId, "seed");
  }
}

// ------------------------------------------------------------------ kitchens

const SLOT_TIMES = {
  breakfast: { windowStart: "07:30", windowEnd: "09:30", cutoffDay: "previous_day", cutoffTime: "21:00", prepStart: "06:30", dispatchTime: "07:15", capacity: 80 },
  lunch: { windowStart: "12:30", windowEnd: "14:30", cutoffDay: "same_day", cutoffTime: "10:00", prepStart: "10:30", dispatchTime: "12:00", capacity: 150 },
  dinner: { windowStart: "19:30", windowEnd: "21:30", cutoffDay: "same_day", cutoffTime: "17:00", prepStart: "17:30", dispatchTime: "19:00", capacity: 120 },
};

// Weekly rotation for subscription menus (index = weekday, 0 = Sunday).
const LUNCH_ROTATION = [
  ["Butter Chicken Bowl", "Dal Ramen", "Paneer Biryani"],
  ["Chicken Biryani", "Tandoori Cauliflower Bowl", "Paneer Tikka Masala"],
  ["Butter Chicken", "Dal Ramen", "Jeera Rice"],
  ["The Meal Ji Meal (Signature)", "Paneer Bao (3 pcs)", "Tandoori Cauliflower Bowl"],
  ["Chicken Biryani", "Paneer Tikka Masala", "Garlic Naan"],
  ["Butter Chicken Bowl", "Paneer Biryani", "Dal Ramen"],
  ["Egg Biryani", "Paneer Tikka Masala", "Butter Naan"],
];
const BREAKFAST_ROTATION = ["Paneer Bao (3 pcs)", "Chicken Tikka Wrap", "Royal Kulfi Shake", "Cold Coffee", "Biryani Arancini (4 pcs)"];

async function seedKitchenOps(kitchens, img) {
  for (const [key, kitchen] of Object.entries(kitchens)) {
    const { about } = KITCHEN_SETUP[key];
    const { image, gallery, ...text } = about;
    const update = { about: { ...text, imageUrl: img[image] || null, gallery: gallery.map((name) => img[name]).filter(Boolean) } };
    if (kitchen.status !== "active") Object.assign(update, { status: "active", acceptingOrders: true });
    await Kitchen.updateOne({ _id: kitchen._id }, { $set: update });

    for (const [slot, times] of Object.entries(SLOT_TIMES)) await slots.saveSlot(kitchen._id, slot, times);
    const dishes = new Map((await KitchenDish.find({ kitchen: kitchen._id, isActive: true }).lean()).map((dish) => [dish.name, String(dish._id)]));
    const ids = (names) => names.map((name) => dishes.get(name)).filter(Boolean);
    for (let weekday = 0; weekday < 7; weekday += 1) {
      // Prepare-meal screen: three days of the rotation (about 9 dishes over several categories).
      const spread = (offset) => [...new Set([0, 1, 2].flatMap((step) => LUNCH_ROTATION[(weekday + offset + step) % 7]))];
      const lunch = ids(spread(0));
      if (lunch.length) await slots.saveSlotMenu(kitchen._id, { slot: "lunch", weekday, dishIds: lunch, defaultDishIds: lunch.slice(0, 1), note: null });
      const dinner = ids(spread(3));
      if (dinner.length) await slots.saveSlotMenu(kitchen._id, { slot: "dinner", weekday, dishIds: dinner, defaultDishIds: dinner.slice(0, 1) });
      const breakfast = ids([0, 1, 2, 3].map((offset) => BREAKFAST_ROTATION[(weekday + offset) % BREAKFAST_ROTATION.length]));
      if (breakfast.length) await slots.saveSlotMenu(kitchen._id, { slot: "breakfast", weekday, dishIds: breakfast, defaultDishIds: breakfast.slice(0, 1) });
    }
  }
}

// ------------------------------------------------------------------ plans (the app's MealJi Plus cards)

const PLAN_BASE = { cycleDays: 30, cycleLabel: "Monthly", slots: ["breakfast", "lunch", "dinner"], activeDays: [1, 2, 3, 4, 5, 6], mealsPerDay: 3, minItemsPerMeal: 1, billingMethods: ["autopay", "link"], noSelectionPolicy: "auto_shift", autoShiftFallback: "chef_default", maxShiftsPerCycle: 4, maxAutoShiftsPerCycle: 6, deliveryIncluded: true };
const PLANS = [
  { ...PLAN_BASE, code: "BASIC_MONTHLY", name: "Basic Monthly", subtitle: "Simple and light meals", image: "mealsHeroKitchen", pricePaise: 349900, maxItemsPerMeal: 1, benefits: ["3+ Food Categories", "3 meals / Day", "Free doorstep delivery", "2 vegetable dishes", "Fresh salad", "4 chapatis", "1 sweet"], sortOrder: 1 },
  { ...PLAN_BASE, code: "STANDARD_MONTHLY", name: "Standard Monthly", subtitle: "Everyday healthy home meals", image: "completeMeal", badge: "Most popular", isPopular: true, pricePaise: 449900, maxItemsPerMeal: 2, benefits: ["5+ Food Categories", "3 meals / Day", "Free doorstep delivery", "2 vegetable dishes", "Fresh salad", "4 chapatis", "1 sweet"], perks: { freeDeliveryOnOrders: true, orderDiscountPercent: 10 }, sortOrder: 2 },
  // The app's card says "4 meals / Day"; plans support up to 3 slots, so Premium is 3 larger meals.
  { ...PLAN_BASE, code: "PREMIUM_MONTHLY", name: "Premium Monthly", subtitle: "Gourmet meals, extra variety", image: "comboSpread", pricePaise: 549900, maxItemsPerMeal: 3, benefits: ["7+ Food Categories", "3 meals / Day", "Free doorstep delivery", "3 vegetable dishes", "Fresh salad", "5 chapatis", "2 sweets"], perks: { freeDeliveryOnOrders: true, orderDiscountPercent: 15 }, sortOrder: 3 },
];

async function seedPlans(img) {
  for (const { image, ...plan } of PLANS) {
    const data = { ...plan, imageUrl: img[image] || null, cities: ["Bengaluru"] };
    const row = await SubscriptionPlan.findOne({ code: plan.code }).lean();
    if (!row) {
      const created = await plans.savePlan(null, data);
      await plans.setPlanStatus(created.planId, "active");
    } else if (row.status !== "retired") {
      await SubscriptionPlan.updateOne({ _id: row._id }, { $set: { imageUrl: data.imageUrl } });
    }
  }
}

// ------------------------------------------------------------------ content & offers (start → home)

async function seedContent(kitchens, img) {
  // Placements follow the app's home: promo strip in the header, the
  // signature carousel (4 slides), the Meal Combos card and How we cook.
  const banners = [
    { placement: "home_hero", eyebrow: "OUR SIGNATURE CHICKEN BIRYANI", title: "A BOWL OF HAPPINESS", highlight: "HAPPINESS", subtitle: "Rich flavours. Freshly cooked. Always for you.", ctaLabel: "Order Now", deepLink: "mealji://menu?category=biryani", image: "heroChickenBiryani", sortOrder: 0 },
    { placement: "home_hero", eyebrow: "24-HOUR MAKHANI", title: "BUTTER CHICKEN, DONE RIGHT", highlight: "DONE RIGHT", subtitle: "Real butter. No cornstarch. No shortcuts.", ctaLabel: "Order Now", deepLink: "mealji://menu?category=signature-bowls", image: "heroButterChicken", sortOrder: 1 },
    { placement: "home_hero", eyebrow: "NEW HERE?", title: "₹100 OFF YOUR FIRST ORDER", highlight: "₹100 OFF", subtitle: "Use code WELCOME100 on orders above ₹299.", ctaLabel: "Order Now", couponCode: "WELCOME100", deepLink: "mealji://menu", image: "heroButterChickenRice", sortOrder: 2 },
    { placement: "home_hero", eyebrow: "MEAL JI PLUS", title: "MEALS SORTED FOR THE MONTH", highlight: "SORTED", subtitle: "Plans from ₹3,499 a month with free delivery.", ctaLabel: "See plans", deepLink: "mealji://plus", image: "heroKitchenChef", sortOrder: 3 },
    { placement: "home_combos", title: "MEAL COMBOS", highlight: "COMBOS", subtitle: "Great food. Better together.", ctaLabel: "Explore Combos", deepLink: "mealji://combos", image: "mealCombos", sortOrder: 0 },
    { placement: "home_how_we_cook", title: "How we cook", subtitle: "24-hour makhani, breads puffed to order, zero preservatives.", deepLink: "mealji://about-chef", image: "howWeCook", sortOrder: 0 },
    // Menu tab's card and the Combos screen header, as the app draws them.
    { placement: "menu_hero", title: "MEAL COMBOS", highlight: "COMBOS", subtitle: "Great food. Better together.", ctaLabel: "Explore Combos", deepLink: "mealji://combos", image: "mealCombos", sortOrder: 0 },
    { placement: "combos_intro", eyebrow: "Curated by the chef", title: "Meal Ji Meals", highlight: "Meals", subtitle: "Complete combos, priced fairly.\nSkip the decisions, keep the eating.", image: "comboSpread", sortOrder: 0 },
    { placement: "combos_hero", eyebrow: "MEAL JI MEALS", title: "Bigger Meals\nHappier Moments", highlight: "Happier Moments", subtitle: "Chef-curated combos for every mood.", ctaLabel: "Signature Meal", deepLink: "mealji://combos?signature=true", image: "mealJiMeal", sortOrder: 0 },
    { placement: "offers", title: "Flat ₹150 off this weekend", subtitle: "Code FOODIE150 on orders above ₹599", couponCode: "FOODIE150", image: "dealsGiftbox", sortOrder: 0 },
    { placement: "offers", title: "Free delivery above ₹249", subtitle: "Code FREEDEL", couponCode: "FREEDEL", image: "dealsScooter", sortOrder: 1 },
    { placement: "offers", title: "20% off up to ₹100", subtitle: "Code MEALJI20 on orders above ₹299", couponCode: "MEALJI20", image: "dealsChefKiss", sortOrder: 2 },
  ];
  // The old Menu card (“Today's bestsellers”) was replaced by the app's combos card.
  await Banner.deleteMany({ placement: "menu_hero", title: "Today's bestsellers" });
  // Earlier seeds had the header promo as a banner; the home theme carries it now.
  await Banner.deleteMany({ placement: "home_promo", title: "Foodie Weekend" });
  for (const { image, ...banner } of banners) {
    const data = { ...banner, imageUrl: img[image] || null, cities: ["Bengaluru"], isActive: true };
    const found = await Banner.findOne({ placement: banner.placement, title: banner.title }).lean();
    await content.saveBanner(found ? String(found._id) : null, data);
  }

  // The app's three onboarding steps: each names the layout the app draws
  // (chef mascot, menu grid, fresh benefits), the highlighted words and the button.
  const slides = [
    { layout: "chef", title: "Hey. I'm the chef at Meal Ji.", highlight: "Meal Ji.", subtitle: "One kitchen. One menu. Cooked and packed by the same people every time.", ctaLabel: "Show me the menu", image: "mascot", sortOrder: 0 },
    {
      layout: "menu", title: "A short menu. Every dish, a hero.", highlight: "hero.", subtitle: "Nine signature bowls, bao, wraps and desserts. No filler. No maybes.", ctaLabel: "Continue", image: "onboardMenu", sortOrder: 1,
      items: [["Signature Bowls", "butterChickenBowl"], ["Steamed Bao", "paneerBao"], ["Global Wraps", "tikkaWrap"], ["Street Snacks", "biryaniArancini"], ["Comfort Curries", "dalRamen"], ["Desserts", "gulabCheesecake"]],
    },
    {
      layout: "fresh", title: "Made in the last hour. Delivered warm.", highlight: "Delivered warm.", subtitle: "Every dish is fresh out the pan. We deliver in 25–35 minutes, or you pick it up in 15.", ctaLabel: "Let's eat", image: "onboardFresh", sortOrder: 2,
      items: [["Hot Meals"], ["Real Ingredients"], ["Happier You"]],
    },
  ];
  for (const { image, items = [], ...slide } of slides) {
    const found = await OnboardingSlide.findOne({ title: slide.title }).lean();
    await content.saveSlide(found ? String(found._id) : null, {
      ...slide,
      imageUrl: img[image] || null,
      items: items.map(([title, itemImage]) => ({ title, imageUrl: itemImage ? img[itemImage] || null : null })),
      isActive: true,
    });
  }

  await seedThemes(img);

  // Home layout in the app's order.
  await content.saveSections([
    { key: "hero", type: "banners", config: { placement: "home_hero" } },
    { key: "categories", type: "categories", title: "Today's Menu" },
    { key: "combos", type: "combos", title: "Meal Combos", config: { placement: "home_combos" } },
    { key: "features", type: "features", config: { items: [{ icon: "fast_delivery", imageUrl: img.featureFastDelivery, title: "Fast Delivery", subtitle: "25–35 min" }, { icon: "fresh_ingredients", imageUrl: img.featureFreshIngredients, title: "Fresh Ingredients", subtitle: "Locally sourced" }, { icon: "hygienic_kitchen", imageUrl: img.featureHygienicKitchen, title: "Hygienic Kitchen", subtitle: "100% safe" }] } },
    { key: "usual", type: "usual", title: "Your usual?", subtitle: "Order again in one tap", config: { limit: 6 } },
    { key: "plus", type: "subscription_promo", title: "Meal Ji Plus" },
    { key: "how_we_cook", type: "how_we_cook", title: "How we cook", config: { placement: "home_how_we_cook" } },
    { key: "popular", type: "popular", title: "Popular today", config: { limit: 8 } },
  ]);

  const now = Date.now();
  const offers = [
    { code: "WELCOME100", title: "₹100 off your first order", description: "For your first Meal Ji order", type: "flat", value: 10000, minOrderPaise: 29900, firstOrderOnly: true, perUserLimit: 1, terms: ["Valid on your first order only", "Minimum order ₹299"] },
    { code: "FOODIE150", title: "Foodie Weekend: flat ₹150 off", description: "On orders above ₹599", type: "flat", value: 15000, minOrderPaise: 59900, perUserLimit: 2, terms: ["Minimum order ₹599", "Up to 2 times per customer"] },
    { code: "MEALJI20", title: "20% off up to ₹100", description: "On orders above ₹299", type: "percent", value: 20, maxDiscountPaise: 10000, minOrderPaise: 29900, perUserLimit: 3, terms: ["Up to 3 times per customer"] },
    { code: "FREEDEL", title: "Free delivery", description: "On orders above ₹249", type: "free_delivery", value: 0, minOrderPaise: 24900, perUserLimit: 5 },
    { code: "UPI25", title: "₹25 off with UPI", description: "Pay with any UPI app", type: "flat", value: 2500, minOrderPaise: 14900, paymentMethods: ["upi"], perUserLimit: 2 },
    { code: "BOO131", title: "Spooky Bites: flat ₹131 off", description: "Halloween week, orders above ₹499", type: "flat", value: 13100, minOrderPaise: 49900, validFrom: istDateTime(HALLOWEEN_FROM, "00:00"), validTo: istDateTime("2026-11-01", "00:00"), perUserLimit: 1 },
    { code: "DIWALI100", title: "₹100 off this Diwali", description: "Festive offer on orders above ₹499", type: "flat", value: 10000, minOrderPaise: 49900, validFrom: istDateTime("2026-11-03", "00:00"), validTo: istDateTime("2026-11-13", "00:00"), perUserLimit: 1 },
    { code: "MONSOON15", title: "15% off (ended)", type: "percent", value: 15, maxDiscountPaise: 7500, validFrom: new Date(now - 60 * 86_400_000), validTo: new Date(now - 30 * 86_400_000), isActive: false },
  ];
  for (const offer of offers) {
    const found = await Coupon.findOne({ code: offer.code }).lean();
    if (!found) await coupons.saveCoupon(null, { isPublic: true, isActive: true, ...offer });
    else if (["BOO131", "DIWALI100"].includes(offer.code)) await Coupon.updateOne({ _id: found._id }, { $set: { validFrom: offer.validFrom, validTo: offer.validTo } });
  }

  // Invoicing entity (GST) and delivery partner accounts.
  let entity = await BillingEntity.findOne({ invoicePrefix: "MJ" }).lean();
  if (!entity) {
    const created = await billing.createEntity({ legalName: "MealJi Foods Private Limited", tradeName: "Meal Ji", gstin: "29AAQCM4821K1Z7", fssai: "11225999000123", pan: "AAQCM4821K", addressLine: "3rd Floor, 80 Feet Road, 4th Block, Koramangala", city: "Bengaluru", state: "Karnataka", stateCode: "29", pincode: "560034", email: "billing@mealji.example", phone: "08040001234", invoicePrefix: "MJ", logoUrl: img.logo || null, signatory: "Authorised signatory", isDefault: true, isActive: true });
    entity = { _id: created.entityId };
  } else if (img.logo) {
    await BillingEntity.updateOne({ _id: entity._id }, { $set: { logoUrl: img.logo } });
  }
  for (const kitchen of Object.values(kitchens)) if (!kitchen.billingEntity) await billing.mapKitchen(String(kitchen._id), String(entity._id));
  if (!(await DeliveryProviderAccount.exists({ name: "MealJi riders (manual dispatch)" }))) {
    await delivery.saveProviderAccount(null, { provider: "manual", name: "MealJi riders (manual dispatch)", cities: ["bengaluru"], credentials: {}, isActive: true });
  }
}

// ------------------------------------------------------------------ home header themes

// Halloween starts on the day the seed runs (or 24 Oct, whichever is earlier)
// so the app team can see the seasonal header right away; it still ends on
// 1 Nov, after which the default comes back and Diwali takes over on 3 Nov.
const previewFrom = (date) => (istDateKey() < date ? istDateKey() : date);
const HALLOWEEN_FROM = previewFrom("2026-10-24");

// The default is today's app header exactly; Halloween and Diwali switch on by date.
const HOME_THEMES = [
  {
    name: "Meal Ji Indigo", isDefault: true, priority: 0,
    header: { backgroundColors: ["#2C40A6", "#192881"], gradientAngle: 180, background: "headerIndigo", statusBarStyle: "light", statusBarColor: "#2C40A6", textColor: "#FFFFFF", subTextColor: "#FFFFFFCC" },
    promo: { title: "Foodie Weekend", subtitle: "Flat ₹150 OFF on delights!", ctaLabel: "ORDER NOW", deepLink: "mealji://offers", couponCode: "FOODIE150", left: "promoTaco", right: "promoSushi", backgroundColors: [], titleColor: "#FFFFFF", subtitleColor: "#FFFFFFCC", ctaColor: "#FF5A1F", ctaTextColor: "#FFFFFF" },
  },
  {
    name: "Halloween: Spooky Bites", priority: 10, startsAt: HALLOWEEN_FROM, endsAt: "2026-11-01",
    header: { backgroundColors: ["#FF7A00", "#3B0A57", "#1A0B2E"], gradientAngle: 160, statusBarStyle: "light", statusBarColor: "#3B0A57", textColor: "#FFFFFF", subTextColor: "#FFE0B2" },
    promo: { title: "Spooky Bites", badge: "BOO", subtitle: "Flat ₹131 OFF, trick or treat!", ctaLabel: "GRAB A TREAT", deepLink: "mealji://offers", couponCode: "BOO131", left: "halloweenPumpkin", right: "halloweenGhost", backgroundColors: ["#2A0F45", "#14081F"], titleColor: "#FFB74D", subtitleColor: "#FFFFFFCC", ctaColor: "#FF7A00", ctaTextColor: "#FFFFFF" },
  },
  {
    name: "Diwali: Festival of Lights", priority: 20, startsAt: "2026-11-03", endsAt: "2026-11-13",
    header: { backgroundColors: ["#FFB300", "#C2410C", "#7A1E00"], gradientAngle: 170, statusBarStyle: "light", statusBarColor: "#C2410C", textColor: "#FFFFFF", subTextColor: "#FFF3D6" },
    promo: { title: "Festival of Lights", badge: "DIWALI", subtitle: "Flat ₹100 OFF on festive feasts", ctaLabel: "ORDER NOW", deepLink: "mealji://offers", couponCode: "DIWALI100", left: "diwaliDiya", right: "diwaliGift", backgroundColors: ["#5C1600", "#3A0E00"], titleColor: "#FFD54F", subtitleColor: "#FFFFFFCC", ctaColor: "#FFB300", ctaTextColor: "#3A0E00" },
  },
];

async function seedThemes(img) {
  for (const { header: { background, ...header }, promo: { left, right, ...promo }, startsAt, endsAt, ...theme } of HOME_THEMES) {
    const data = {
      ...theme,
      startsAt: startsAt ? istDateTime(startsAt, "00:00") : null,
      endsAt: endsAt ? istDateTime(endsAt, "00:00") : null,
      cities: [],
      header: { ...header, backgroundImageUrl: img[background] || null },
      promo: { ...promo, isVisible: true, leftImageUrl: img[left] || null, rightImageUrl: img[right] || null },
    };
    const found = await HomeTheme.findOne({ name: theme.name }).lean();
    await themesService.saveTheme(found ? String(found._id) : null, data);
  }
}

// ------------------------------------------------------------------ support & loyalty

async function seedSupportAndRewards(kitchens, img) {
  // The app's “How can we help you?” tiles (My Order, Payments, Offers & Rewards, Account) and Meal Ji Plus.
  const slaHours = { order: 2, payment: 12, rewards: 24, account: 24, subscription: 12, other: 24 };
  for (const [index, category] of support.DEFAULT_CATEGORIES.entries()) {
    await support.saveCategory(category.key, { ...category, slaHours: slaHours[category.key] || 24, sortOrder: index, isActive: true });
  }
  // Support contacts shown on both Help screens (Live Chat / Call Us / Email Us).
  {
    const { resolveSetting, updateSetting } = await import("../src/modules/settings/settings.service.js");
    const current = (await resolveSetting("support")).values;
    // No made-up phone number: the app hides "Call us" until a real number is set in the console.
    if (!current.email || !current.whatsapp) {
      const req = { auth: { userId: null, role: "superadmin", user: { name: "Seed" } }, headers: {}, ip: "127.0.0.1" };
      await updateSetting("support", { values: { phoneHours: "9 AM – 11 PM", email: "support@mealji.in", emailSla: "Within 24 hours", whatsapp: "8047182100", chatEnabled: true, chatEtaMinutes: 2 }, reason: "Demo: support contacts as in the app" }, { req });
    }
  }
  // The app's six questions first (Help & Support), then the rest; Meal Ji Plus questions on its own screen.
  const faqs = [
    ["order", "How can I track my order?", "Open Orders and tap your current order. You can follow it live — from the kitchen to your door — and we send an update at every step."],
    ["order", "Can I cancel or modify my order?", "You can cancel from the order screen until the kitchen accepts it. After that, or to change items, contact us from Help & Support and we'll do our best."],
    ["payment", "How do I get a refund?", "Refunds for cancelled or wrong orders start automatically. They reach UPI within 1–3 working days and cards within 5–7 working days."],
    ["payment", "What payment methods are accepted?", "UPI, credit and debit cards, net banking, wallets (Paytm, PhonePe, GPay) and cash on delivery."],
    ["rewards", "How do Meal Ji Points work?", "You earn 50 points for every delivered order, 100 for rating it, 200 when a friend you invite orders, and 250 on your birthday. Swap points for free dishes on the Rewards tab."],
    ["subscription", "What is Meal Ji Plus?", "Meal Ji Plus is a monthly meal plan: a fresh meal every day, free delivery and member-only rewards. You can pause or change it any time."],
    ["order", "Where is my order?", "Open Orders and tap your order to track it live. You'll also get updates when it's accepted, picked up and delivered."],
    ["payment", "Is cash on delivery available?", "Yes, for orders up to the limit shown at checkout."],
    ["account", "How do I change my phone number?", "Go to Profile, then Phone number, and verify the new number with an OTP."],
    ["subscription", "How do I pause Meal Ji Plus?", "Open Meal Ji Plus, tap Manage, then Pause. You can pause for 1 to 3 months.", "subscription"],
    ["subscription", "What if I forget to pick my meal?", "If you don't choose by the cutoff, we send the chef's pick for the day, so you never miss a meal.", "subscription"],
    ["subscription", "How does billing work?", "Your plan renews automatically on the billing date shown in Meal Ji Plus. You get a reminder before every renewal and a GST invoice after.", "subscription"],
  ];
  // Older wording of two questions (replaced by the app's).
  await Faq.deleteMany({ question: { $in: ["Can I cancel my order?", "When will I get my refund?"] } });
  for (const [index, [category, question, answer, context]] of faqs.entries()) {
    const found = await Faq.findOne({ question }).lean();
    await support.saveFaq(found ? String(found._id) : null, { category, question, answer, context: context || "default", sortOrder: index, isActive: true });
  }
  const canned = [
    ["Apology – late delivery", "We're sorry your order arrived late. We've shared this with the kitchen and our delivery team so it doesn't happen again.", "order"],
    ["Refund initiated", "We've started your refund. It reaches UPI within 1-3 working days and cards within 5-7 working days.", "payment"],
    ["Missing item – refund", "Sorry about the missing item. We've refunded it to your original payment method.", "order"],
    ["Pause instructions", "You can pause Meal Ji Plus from the app: Meal Ji Plus → Manage → Pause. Choose 1 to 3 months.", "subscription"],
    ["Closing – resolved", "Glad we could sort this out! We're closing this ticket; reply anytime if you need more help.", null],
  ];
  for (const [title, body, category] of canned) if (!(await CannedReply.exists({ title }))) await support.saveCanned(null, { title, body, category });

  // The app's Rewards screen: Free Butter Chicken Bowl 800, Free Cold Coffee 400,
  // Free Gulab Jamun 300, Free Garlic Naan (2 pcs) 500, plus two non-dish rewards.
  const dish = async (name) => (await KitchenDish.findOne({ kitchen: kitchens.Koramangala?._id, name }).lean())?._id;
  const catalogRewards = [
    { name: "Free Butter Chicken Bowl", description: "Our signature bowl, on us", points: 800, kind: "dish", value: 0, dishName: "Butter Chicken Bowl", image: "rewardsButterChicken", validDays: 30, sortOrder: 0 },
    { name: "Free Cold Coffee", description: "Added to your next order", points: 400, kind: "dish", value: 0, dishName: "Cold Coffee", image: "coldCoffee", validDays: 15, sortOrder: 1 },
    { name: "Free Gulab Jamun", description: "Added to your next order", points: 300, kind: "dish", value: 0, dishName: "Gulab Jamun (2 pcs)", image: "gulabJamun", validDays: 15, sortOrder: 2 },
    { name: "Free Garlic Naan (2 pcs)", description: "Added to your next order", points: 500, kind: "dish", value: 0, dishQty: 2, dishName: "Garlic Naan", image: "garlicNaan", validDays: 15, sortOrder: 3 },
    { name: "₹50 off your next order", description: "Minimum order ₹199", points: 500, kind: "flat", value: 5000, minOrderPaise: 19900, image: "rewardsChefGift", validDays: 30, sortOrder: 4 },
    { name: "Free delivery", description: "On any one order", points: 300, kind: "free_delivery", value: 0, image: "dealsScooter", validDays: 30, sortOrder: 5 },
  ];
  // Retired names from earlier seeds.
  await Reward.deleteMany({ name: { $in: ["Free Garlic Naan", "Free Butter Chicken (Gold Kadai & above)"] } });
  // Points history titles as the app writes them (older rows used other casing).
  const { RewardTransaction } = await import("../src/modules/rewards/ledger.model.js");
  for (const [old, now] of [["Referral bonus", "Referral Bonus"], ["Welcome bonus", "Welcome Bonus"], ["Review reward", "Review Reward"], ["Rated your order", "Review Reward"], ["Birthday treat", "Birthday Treat"], ["Happy birthday from MealJi", "Birthday Treat"]]) {
    await RewardTransaction.updateMany({ title: old }, { $set: { title: now } });
  }
  for (const { dishName, image, ...reward } of catalogRewards) {
    const data = { ...reward, imageUrl: img[image] || null, isActive: true };
    if (dishName) {
      const dishId = await dish(dishName);
      if (!dishId) continue;
      data.dishId = String(dishId);
    }
    const found = await Reward.findOne({ name: reward.name }).lean();
    await rewards.saveReward(found ? String(found._id) : null, data);
  }
}

// ------------------------------------------------------------------ engagement

const SEGMENTS = [
  { name: "New sign-ups, no order yet", description: "Signed up but never ordered", rules: { op: "all", conditions: [{ field: "ordersCount", operator: "eq", value: 0 }] } },
  { name: "Repeat customers", description: "3 or more delivered orders", rules: { op: "all", conditions: [{ field: "deliveredOrdersCount", operator: "gte", value: 3 }] } },
  { name: "Lapsed 14+ days", description: "Ordered before, nothing in the last 14 days", rules: { op: "all", conditions: [{ field: "ordersCount", operator: "gte", value: 1 }, { field: "daysSinceLastOrder", operator: "gte", value: 14 }] } },
  { name: "High value (₹1,500+)", description: "Lifetime spend of ₹1,500 or more", rules: { op: "all", conditions: [{ field: "lifetimeValuePaise", operator: "gte", value: 150000 }] } },
  { name: "MealJi Plus members", description: "Active subscribers", rules: { op: "all", conditions: [{ field: "isPlusMember", operator: "eq", value: true }] } },
  { name: "Veg lovers", description: "80% or more of items ordered are veg", rules: { op: "all", conditions: [{ field: "vegShare", operator: "gte", value: 0.8 }, { field: "ordersCount", operator: "gte", value: 2 }] } },
  { name: "Plus prospects", description: "Regular customers who don't have Plus yet", rules: { op: "all", conditions: [{ field: "deliveredOrdersCount", operator: "gte", value: 4 }, { field: "isPlusMember", operator: "eq", value: false }] } },
];

async function seedEngagement(actor) {
  await ensureDefaultJourneys();
  const ids = {};
  for (const segment of SEGMENTS) {
    const found = await segments.Segment.findOne({ name: segment.name }).lean();
    ids[segment.name] = found ? String(found._id) : (await segments.saveSegment(null, segment, actor)).segmentId;
  }
  if (!(await Campaign.exists({ name: "Foodie Weekend comeback" }))) {
    await campaigns.saveCampaign(null, { name: "Foodie Weekend comeback", objective: "Bring lapsed customers back with the Foodie Weekend offer", channels: ["inapp", "push"], audience: "segment", segmentId: ids["Lapsed 14+ days"], variants: [{ key: "A", templateKey: "campaign.generic", weight: 1 }], holdoutPercent: 10, data: { title: "Foodie Weekend is here", body: "Flat ₹150 off with FOODIE150 on orders above ₹599." }, couponCode: "FOODIE150", deepLink: "mealji://offers" }, actor);
  }
  if (!(await Campaign.exists({ name: "Try MealJi Plus" }))) {
    await campaigns.saveCampaign(null, { name: "Try MealJi Plus", objective: "Convert regulars to Plus", channels: ["inapp"], audience: "segment", segmentId: ids["Plus prospects"], variants: [{ key: "A", templateKey: "campaign.generic", weight: 1 }, { key: "B", templateKey: "journey.plus_upsell", weight: 1 }], holdoutPercent: 0, data: { title: "Lunch, sorted for the month", body: "26 lunches with free delivery from ₹134 a meal." }, deepLink: "mealji://plus" }, actor);
  }
  if (!(await Experiment.exists({ key: "home_hero_copy" }))) {
    await saveExperiment(null, { key: "home_hero_copy", name: "Home hero copy", description: "Does a price-led headline beat a benefit-led one?", variants: [{ key: "control", weight: 50, config: { headline: "Home-style food, delivered" } }, { key: "price", weight: 50, config: { headline: "Home-style meals from ₹149" } }], allocationPercent: 100, metric: "order_placed", windowDays: 14 });
  }
}

// ------------------------------------------------------------------ activity

async function seedAddresses(kitchens) {
  const out = {};
  for (const customer of DEMO_CUSTOMERS) {
    const user = await User.findOne({ phoneNumber: customer.phone }).lean();
    const kitchen = kitchens[customer.kitchen];
    let address = await Address.findOne({ user: user._id, deletedAt: null }).lean();
    if (!address) {
      const created = await addresses.createAddress(user._id, {
        label: customer.label || "home",
        recipientName: customer.name,
        phone: customer.phone,
        houseFlat: customer.house,
        street: customer.street,
        locality: customer.locality,
        city: "Bengaluru",
        state: "Karnataka",
        pincode: customer.pincode,
        latitude: Number((kitchen.latitude + customer.at[0]).toFixed(6)),
        longitude: Number((kitchen.longitude + customer.at[1]).toFixed(6)),
        isDefault: true,
      });
      address = { _id: created.addressId };
    }
    // The app's "Deliver to" pin: the customer's own address (never a stale test location).
    const pin = await Address.findById(address._id).lean();
    await User.updateOne({ _id: user._id }, { $set: { currentLocation: { latitude: pin.latitude, longitude: pin.longitude, locationText: `${pin.houseFlat}, ${pin.locality}`, area: pin.locality, city: pin.city, state: pin.state, postalCode: pin.pincode, updatedAt: new Date() } } });
    out[customer.phone] = { user, addressId: String(address._id), kitchen };
  }
  return out;
}

// Shifts every timestamp of an order (and its payment/invoice) to `placedAt`,
// with realistic gaps between the steps.
async function backdateOrder(orderId, placedAt, random) {
  const order = await Order.findById(orderId).lean();
  // Realistic timings: about 20–40 min from acceptance to the door.
  const gaps = { placed: 0, accepted: 2 + Math.floor(random() * 4), preparing: 1, ready: 10 + Math.floor(random() * 8), dispatched: 1 + Math.floor(random() * 3), delivered: 8 + Math.floor(random() * 10), cancelled: 4 };
  let at = placedAt.getTime();
  const times = {};
  const history = order.statusHistory.map((entry) => {
    at += minutes(gaps[entry.status] ?? 0);
    times[entry.status] = new Date(at);
    return { ...entry, at: new Date(at) };
  });
  // The promise is counted from acceptance, like real orders (transition to accepted).
  const promisedFrom = (times.accepted || placedAt).getTime();
  const set = { createdAt: placedAt, updatedAt: new Date(at), statusHistory: history, placedAt: times.placed || placedAt, estimatedDeliveryAt: new Date(promisedFrom + minutes(order.etaMinutes || 30)) };
  for (const [status, field] of Object.entries({ accepted: "acceptedAt", ready: "readyAt", dispatched: "dispatchedAt", delivered: "deliveredAt", cancelled: "cancelledAt" })) if (times[status]) set[field] = times[status];
  if (order.rating?.at) set["rating.at"] = new Date(at + minutes(30 + Math.floor(random() * 240)));
  await Order.collection.updateOne({ _id: order._id }, { $set: set });
  await Payment.collection.updateMany({ refType: "order", refId: order._id }, { $set: { createdAt: placedAt, capturedAt: placedAt, updatedAt: placedAt } });
  await Invoice.collection.updateMany({ refType: "order", refId: order._id }, { $set: { createdAt: placedAt, updatedAt: placedAt, issuedAt: placedAt } });
  await Refund.collection.updateMany({ order: order._id }, { $set: { createdAt: new Date(at), updatedAt: new Date(at) } });
}

const RATING_COMMENTS = ["Tasted just like home!", "Hot and fresh, loved the dal.", "Portion could be bigger.", "Perfect lunch, will order again.", "A little too spicy for me.", null, null];

async function placeDemoOrder({ user, addressId, kitchen }, plan, random) {
  // A dish with no slots is available in every slot.
  const dishes = await KitchenDish.find({ kitchen: kitchen._id, isActive: true, approvalStatus: "live", $or: [{ availableSlots: plan.slot }, { availableSlots: { $size: 0 } }] }).lean();
  const combos = await KitchenCombo.find({ kitchen: kitchen._id, isActive: true, approvalStatus: "live" }).lean();
  await cart.clearCart(user._id);
  if (combos.length && random() < 0.2) {
    await cart.addItem(user._id, { comboId: String(combos[Math.floor(random() * combos.length)]._id), qty: 1 });
  } else {
    const count = 1 + Math.floor(random() * 3);
    for (let index = 0; index < count; index += 1) {
      const dish = dishes[Math.floor(random() * dishes.length)];
      const group = (dish.customizationGroups || []).find((item) => item.minSelect > 0);
      await cart.addItem(user._id, { dishId: String(dish._id), qty: random() < 0.2 ? 2 : 1, optionIds: group ? [group.options[Math.floor(random() * group.options.length)].optionId] : [] });
    }
  }
  if (plan.coupon) await cart.applyPromo(user._id, plan.coupon).catch(() => cart.removePromo(user._id));
  const result = await orders.placeOrder(user._id, { addressId, paymentMethod: plan.payment, tipPaise: random() < 0.25 ? 2000 : 0, deliveryMode: "delivery", platform: random() < 0.7 ? "android" : "ios" });
  if (result.payment) {
    const payment = await Payment.findById(result.payment.paymentId);
    await onPaymentCaptured(payment, { gatewayPaymentId: `pay_demo_${payment._id}`, method: plan.payment });
  }
  return result.order.orderId;
}

async function advance(orderId, target, random) {
  const kitchenStep = async (to) => {
    const order = await Order.findById(orderId).lean();
    if (order.status === to) return;
    await orders.transition(orderId, to, { actor: "kitchen", by: { role: "kitchen_admin", name: "Kitchen" } });
  };
  if (target === "cancelled_kitchen") {
    await orders.transition(orderId, "cancelled", { actor: "kitchen", reason: random() < 0.5 ? "Item ran out" : "Kitchen too busy", cancelledBy: "kitchen" });
    return;
  }
  if (target === "cancelled_admin") {
    await kitchenStep("accepted");
    await orders.adminCancel(orderId, { reason: "Rider could not reach the customer", refund: "full" }, { userId: null, name: "Arjun Menon", role: "ops_manager" });
    return;
  }
  const steps = ["accepted", "preparing", "ready", "dispatched", "delivered"];
  for (const step of steps.slice(0, steps.indexOf(target) + 1)) {
    if (step === "dispatched" || step === "delivered") await orders.transition(orderId, step, { actor: "system", note: step === "dispatched" ? "Picked up by rider" : "Delivered" });
    else await kitchenStep(step);
  }
}

async function seedOrders(customers) {
  const demoUsers = Object.values(customers).map((item) => item.user._id);
  // Ratings from older seeds used tags the app does not offer: use the app's chips.
  for (const [old, now] of [["Tasty", "Delicious"], ["Good portion", "On time"]]) {
    await Order.updateMany({ user: { $in: demoUsers }, "rating.tags": old }, { $set: { "rating.tags.$[tag]": now } }, { arrayFilters: [{ tag: old }] });
  }
  if (await Order.exists({ user: { $in: demoUsers } })) {
    logger.info("Demo orders already exist; skipping order history (use --fresh to rebuild)");
    return 0;
  }
  const random = rng(20261007);
  const today = istDateKey();
  let placed = 0;
  for (const customer of DEMO_CUSTOMERS) {
    const entry = customers[customer.phone];
    for (let index = 0; index < customer.orders; index += 1) {
      // Spread orders from sign-up to the customer's last order day (default yesterday).
      const last = customer.lastOrderDaysAgo || 1;
      const daysAgo = Math.max(last, Math.round(customer.days - ((index + 1) * (customer.days - last)) / customer.orders));
      const dinner = random() < 0.35;
      const plan = {
        slot: dinner ? "dinner" : "lunch",
        payment: ["upi", "upi", "upi", "card", "cod", "cod"][Math.floor(random() * 6)],
        coupon: index === 0 ? "WELCOME100" : random() < 0.15 ? "MEALJI20" : null,
      };
      const outcome = random();
      const target = outcome < 0.05 ? "cancelled_kitchen" : outcome < 0.08 && plan.payment !== "cod" ? "cancelled_admin" : "delivered";
      if (target === "cancelled_kitchen") plan.payment = "cod";
      const orderId = await placeDemoOrder(entry, plan, random);
      await advance(orderId, target, random);
      if (target === "delivered" && plan.payment === "cod") await invoiceOrder(await Order.findById(orderId).lean());
      if (target === "delivered" && random() < 0.65) {
        const food = random() < 0.75 ? 5 : random() < 0.6 ? 4 : 3;
        await orders.rateOrder(entry.user._id, orderId, { foodRating: food, deliveryRating: food >= 4 ? 5 : 4, comment: RATING_COMMENTS[Math.floor(random() * RATING_COMMENTS.length)], tags: food === 5 ? ["Delicious", "Fresh"] : ["On time"] });
      }
      const hour = dinner ? "19:" : "12:";
      const at = istDateTime(addIstDays(today, -daysAgo), `${hour}${String(10 + Math.floor(random() * 45)).padStart(2, "0")}`);
      await backdateOrder(orderId, at, random);
      placed += 1;
    }
  }
  // Today's live board: one order at each kitchen-side step.
  const live = [["9000000031", "placed"], ["9000000033", "preparing"], ["9000000032", "dispatched"], ["9000000037", "accepted"], ["9000000038", "ready"]];
  for (const [phone, target] of live) {
    const orderId = await placeDemoOrder(customers[phone], { slot: "lunch", payment: "upi", coupon: null }, random);
    if (target !== "placed") await advance(orderId, target, random);
    placed += 1;
  }
  return placed;
}

async function seedSubscriptions(customers) {
  const members = DEMO_CUSTOMERS.filter((customer) => customer.plus);
  let created = 0;
  for (const [index, customer] of members.entries()) {
    const { user, addressId } = customers[customer.phone];
    if (await Subscription.exists({ user: user._id })) continue;
    const planCode = ["STANDARD_MONTHLY", "BASIC_MONTHLY", "PREMIUM_MONTHLY"][index % 3];
    const { payment } = await subscriptions.checkout(user._id, { planCode, billingMethod: index === 2 ? "link" : "autopay", addressId });
    await onPaymentCaptured(await Payment.findById(payment.paymentId), { gatewayPaymentId: `pay_demo_sub_${payment.paymentId}`, method: "upi" });
    created += 1;
  }
  return created;
}

// Subscribers pick lunch for their next few serving days (the kitchen's
// production sheet and the app's meal plan then have data).
async function seedMealPicks() {
  const random = rng(77);
  let picked = 0;
  for (const sub of await Subscription.find({ status: "active" }).lean()) {
    for (let offset = 1; offset <= 5; offset += 1) {
      const date = addIstDays(istDateKey(), offset);
      for (const slot of sub.planSnapshot?.slots || ["lunch"]) {
        if (await MealSelection.exists({ subscription: sub._id, date, slot, status: { $ne: "open" } })) continue;
        const menu = await slots.menuFor(sub.kitchen, slot, date);
        if (!menu?.dishes?.length) continue;
        const dish = menu.dishes[Math.floor(random() * menu.dishes.length)];
        try {
          await saveSelection(sub.user, { date, slot, items: [{ dishId: dish.dishId, qty: 1 }] });
          picked += 1;
        } catch {
          // Not a serving day for this plan, or past the cutoff.
        }
      }
    }
  }
  return picked;
}

async function seedTickets(customers) {
  const demoUsers = Object.values(customers).map((item) => item.user._id);
  if (await SupportTicket.exists({ user: { $in: demoUsers } })) return 0;
  const agent = await User.findOne({ phoneNumber: "9000000006" }).lean();
  const agentRef = { userId: agent?._id, name: agent?.name || "Support", role: "agent" };
  const recent = async (phone) => Order.findOne({ user: customers[phone].user._id, status: "delivered" }).sort({ createdAt: -1 }).lean();
  const tickets = [
    { phone: "9000000032", input: { category: "order", issueType: "Missing item", subject: "Masala papad missing from my order", description: "My order came without the masala papad I paid for." }, order: true, reply: "Sorry about the missing papad! We've refunded it to your original payment method.", status: "resolved" },
    { phone: "9000000034", input: { category: "order", issueType: "Late delivery", subject: "Order arrived 30 minutes late", description: "The food was good but it came really late and was lukewarm." }, order: true, reply: "We're sorry your order arrived late. We've shared this with the kitchen and our delivery team.", status: "pending_customer" },
    { phone: "9000000035", input: { category: "payment", issueType: "Charged twice", subject: "Charged twice for one order", description: "I see two debits of the same amount on my UPI app for one order." }, order: true, status: "open" },
    { phone: "9000000033", input: { category: "subscription", issueType: "Change plan", subject: "Want to upgrade to Premium", description: "Can I move from Standard to Premium Monthly from next week?" }, status: "open" },
    { phone: "9000000039", input: { category: "account", issueType: "Login", subject: "OTP not received", description: "I didn't get the OTP the first time I tried to sign in." }, reply: "The OTP can take up to a minute. If it doesn't arrive, tap Resend. Closing this for now.", status: "closed" },
  ];
  for (const ticket of tickets) {
    const { user } = customers[ticket.phone];
    const order = ticket.order ? await recent(ticket.phone) : null;
    const created = await support.createTicket(user._id, { ...ticket.input, orderId: order ? String(order._id) : undefined });
    if (ticket.reply) await support.addMessage(created.ticketId, { body: ticket.reply }, agentRef);
    if (ticket.status !== "open") await support.setStatus(created.ticketId, { status: ticket.status, assigneeId: agent?._id, assigneeName: agent?.name });
  }
  return tickets.length;
}

// Opens the demo kitchens around the clock while orders are placed, so the
// seed works at any time of day; their real hours are set afterwards.
async function withKitchensOpen(kitchens, run) {
  const ids = Object.values(kitchens).map((kitchen) => kitchen._id);
  await Kitchen.updateMany({ _id: { $in: ids } }, { $set: { opensAt: "00:00", closesAt: "23:59", weeklyHours: [], closures: [], acceptingOrders: true, status: "active" } });
  try {
    return await run();
  } finally {
    for (const [key, kitchen] of Object.entries(kitchens)) await Kitchen.updateOne({ _id: kitchen._id }, { $set: KITCHEN_SETUP[key].hours });
  }
}

// ------------------------------------------------------------------ notifications inbox

// The Notifications screen's other tabs (Offers, Account) with the app's own
// wording, so every tab has something to show for the demo customers.
async function seedInbox(customers) {
  const { Notification } = await import("../src/modules/notification/notification.model.js");
  const hours = (n) => new Date(Date.now() - n * 3_600_000);
  const ITEMS = [
    { category: "offers", title: "Special Offer Just for You", body: "Get ₹150 off on Butter Chicken Bowls. Use code FOODIE150.", icon: "gift", iconColor: "#EA580C", deepLink: { url: "mealji://offers" }, createdAt: hours(26) },
    { category: "account", title: "We'd Love Your Feedback", body: "How was your last order? Tell us what you loved and help us serve you better.", icon: "heart", iconColor: "#E11D48", deepLink: { url: "mealji://orders" }, createdAt: hours(80) },
    { category: "account", title: "We're Now in 50+ Cities!", body: "Good food now closer to you. Thanks for being part of the Meal Ji journey!", icon: "megaphone", iconColor: "#2563EB", createdAt: hours(24 * 9) },
  ];
  for (const { user } of Object.values(customers)) {
    for (const item of ITEMS) {
      if (await Notification.exists({ user: user._id, title: item.title })) continue;
      await Notification.create({ ...item, user: user._id, isRead: false });
    }
  }
}

// ------------------------------------------------------------------ order timings

// Demo orders from older seed runs took 40–70 min against a ~30 min promise, so
// every past order read “30 min late”. Give them the same realistic spread as
// new seeds (a few minutes early to a few minutes late). Runs once.
async function realignDemoPromises() {
  const state = mongoose.connection.db.collection("seedstate");
  if (await state.findOne({ _id: "order-promises-v2" })) return;
  const demoUsers = await User.find({ phoneNumber: { $in: DEMO_CUSTOMERS.map((c) => c.phone) } }).select("_id").lean();
  const orders = await Order.find({ user: { $in: demoUsers.map((u) => u._id) }, status: "delivered", deliveredAt: { $ne: null } }).select("deliveredAt acceptedAt placedAt").lean();
  let n = 0;
  for (const order of orders) {
    const offsetMin = ((n * 7) % 13) - 6; // −6 … +6 minutes around the delivery time
    await Order.collection.updateOne({ _id: order._id }, { $set: { estimatedDeliveryAt: new Date(new Date(order.deliveredAt).getTime() + offsetMin * 60_000) } });
    n += 1;
  }
  await state.updateOne({ _id: "order-promises-v2" }, { $set: { at: new Date(), orders: n } }, { upsert: true });
}

// ------------------------------------------------------------------ app settings

// Switches the app's screens need on for the demo: Checkout's “Schedule for later”
// and “Tip for your rider (₹20 / ₹30 / ₹50)”.
async function seedAppSettings(actor) {
  const { resolveSetting, updateSetting } = await import("../src/modules/settings/settings.service.js");
  const req = { auth: { userId: actor.userId ? String(actor.userId) : null, role: actor.role, user: { name: actor.name } }, headers: {}, ip: "127.0.0.1" };
  if (!(await resolveSetting("app")).values.featureScheduledDelivery) {
    await updateSetting("app", { values: { featureScheduledDelivery: true }, reason: "Demo: Checkout shows Schedule for later" }, { req });
  }
  if (!(await resolveSetting("pricing")).values.tipEnabled) {
    await updateSetting("pricing", { values: { tipEnabled: true }, reason: "Demo: Checkout shows Tip for your rider" }, { req });
  }
}

// ------------------------------------------------------------------ favourites and search

// Favourites for the demo customers (Favourites screen, hearts) and a week of
// searches so Trending and Recent are not empty.
async function seedFavoritesAndSearches(customers) {
  const { Favorite } = await import("../src/modules/favorites/favorites.model.js");
  const { SearchLog } = await import("../src/modules/search/search.routes.js");
  const kitchen = (await demoKitchens()).Koramangala;
  const dishes = new Map((await KitchenDish.find({ kitchen: kitchen._id, isActive: true }).select("name").lean()).map((dish) => [dish.name, dish._id]));
  const FAVORITES = {
    "9000000031": ["Butter Chicken Bowl", "Gulab Cheesecake", "Paneer Bao (3 pcs)", "Mutton Biryani"],
    "9000000032": ["Chicken Biryani", "Royal Kulfi Shake"],
    "9000000033": ["Dal Ramen"],
  };
  const TRENDING = ["Butter chicken", "Bao", "Ramen", "Kulfi", "Meal Ji Meal", "Biryani"];
  const RECENT = { "9000000031": ["Chicken wrap", "Gulab jamun", "Kulfi shake"] };
  const users = Object.values(customers).map((customer) => customer.user);
  const normalize = (text) => text.toLowerCase().trim();
  for (const user of users) {
    for (const name of FAVORITES[user.phoneNumber] || []) {
      const dish = dishes.get(name);
      if (dish) await Favorite.updateOne({ user: user._id, dish }, { $setOnInsert: { user: user._id, dish } }, { upsert: true });
    }
  }
  // Only once per customer: searches are history, not settings.
  const done = new Set((await SearchLog.distinct("user", { user: { $in: users.map((user) => user._id) }, normalized: "meal ji meal" })).map(String));
  const rows = [];
  users.forEach((user, index) => {
    if (done.has(String(user._id))) return;
    TRENDING.slice(0, 5 + (index % 2)).forEach((query, i) => rows.push({ user: user._id, kitchen: kitchen._id, query, normalized: normalize(query), results: 3, createdAt: new Date(Date.now() - (i + index) * 3_600_000) }));
    (RECENT[user.phoneNumber] || []).forEach((query, i) => rows.push({ user: user._id, kitchen: kitchen._id, query, normalized: normalize(query), results: 2, createdAt: new Date(Date.now() - (i + 1) * 60_000) }));
  });
  if (rows.length) await SearchLog.insertMany(rows);
}

// ------------------------------------------------------------------ entry

export async function seedDemoData({ fresh = false } = {}) {
  if (fresh) await wipeTestData();
  await seedAccounts();
  const kitchens = await demoKitchens();
  if (!kitchens.Koramangala || !kitchens.Indiranagar) throw new Error("Demo kitchens are missing; run the base seed first");
  const superadmin = await User.findOne({ phoneNumber: "9000000001" }).lean();
  const actor = { userId: superadmin?._id || null, name: superadmin?.name || "Seed", role: "superadmin" };

  const img = await seedImages();
  if (img.profileAvatar) await User.updateOne({ phoneNumber: "9000000031" }, { $set: { avatarUrl: img.profileAvatar } });
  await seedCatalog(kitchens, img);
  await seedKitchenOps(kitchens, img);
  await seedPlans(img);
  await seedContent(kitchens, img);
  await seedSupportAndRewards(kitchens, img);

  const customers = await seedAddresses(await demoKitchens());
  const { orderCount, subscriptionCount } = await withKitchensOpen(await demoKitchens(), async () => ({
    orderCount: await seedOrders(customers),
    subscriptionCount: await seedSubscriptions(customers),
  }));
  const ticketCount = await seedTickets(customers);
  const mealPicks = await seedMealPicks();

  // Dashboards, traits and segment sizes from the history just created.
  for (let offset = 0; offset <= 60; offset += 1) await rollupDay(addIstDays(istDateKey(), -offset));
  for (const customer of Object.values(customers)) await computeTraits(customer.user._id);
  await seedEngagement(actor);
  await seedFavoritesAndSearches(customers);
  await realignDemoPromises();
  await seedInbox(customers);
  await seedAppSettings(actor);
  await segments.refreshSegmentSizes();
  // Last: the availability mix (after demo orders, which need every dish orderable).
  const availabilityRules = await seedDishAvailability(await demoKitchens());

  logger.info({
    staff: DEMO_STAFF.map((item) => `${item.role}: ${item.phone}`),
    customers: `${DEMO_CUSTOMERS[0].phone}–${DEMO_CUSTOMERS.at(-1).phone}`,
    ordersPlaced: orderCount,
    subscriptions: subscriptionCount,
    tickets: ticketCount,
    mealPicks,
    availabilityRules,
  }, "Demo data is ready");
}
