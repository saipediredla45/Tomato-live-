export interface SuggestedOrderItem {
  id: string;
  name: string;
  category: string;
  estimatedPrice: number;
  description: string;
  isVegetarian: boolean;
}

export function formatInr(amount: number | string): string {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '₹0.00';
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export interface DeliveryTimingEstimate {
  minMinutes: number;
  maxMinutes: number;
  estimatedMinutes: number;
  prepMinutes: number;
  travelMinutes: number;
  label: string;
}

const ROAD_DISTANCE_FACTOR = 1.3;
const CITY_DELIVERY_SPEED_KMH = 24;
const DEFAULT_PREP_MINUTES = 3;
const HANDOFF_BUFFER_MINUTES = 1;

/**
 * Estimates order delivery time from straight-line distance (adjusted for road distance),
 * kitchen preparation time, and pickup/drop-off buffer — matching real wall-clock delivery speed.
 */
export function estimateDeliveryTiming(
  distanceKm: number | null | undefined,
  prepTimeMinutes?: number | null,
): DeliveryTimingEstimate {
  const prepMinutes =
    typeof prepTimeMinutes === 'number' && Number.isFinite(prepTimeMinutes) && prepTimeMinutes > 0
      ? Math.max(2, Math.min(45, Math.round(prepTimeMinutes)))
      : DEFAULT_PREP_MINUTES;

  const hasValidDistance =
    typeof distanceKm === 'number' && Number.isFinite(distanceKm) && distanceKm >= 0;

  if (!hasValidDistance) {
    const base = prepMinutes + 6;
    const minMinutes = Math.max(5, Math.floor(base / 5) * 5);
    const maxMinutes = minMinutes + 5;
    return {
      minMinutes,
      maxMinutes,
      estimatedMinutes: Math.round((minMinutes + maxMinutes) / 2),
      prepMinutes,
      travelMinutes: 6,
      label: `${minMinutes}–${maxMinutes} min`,
    };
  }

  const roadKm = distanceKm * ROAD_DISTANCE_FACTOR;
  const travelMinutes = Math.max(1, Math.round((roadKm / CITY_DELIVERY_SPEED_KMH) * 60));
  const rawTotal = prepMinutes + HANDOFF_BUFFER_MINUTES + travelMinutes;
  const minMinutes = Math.max(4, Math.floor(rawTotal / 2) * 2);
  const maxMinutes = minMinutes + (distanceKm >= 5 ? 6 : 3);
  return {
    minMinutes,
    maxMinutes,
    estimatedMinutes: rawTotal,
    prepMinutes,
    travelMinutes,
    label: `${minMinutes}–${maxMinutes} min`,
  };
}

/**
 * Provides an expected menu matched to a restaurant's cuisine/name with realistic INR (₹) pricing.
 */
export function getSuggestedItemsForCuisine(
  primaryType: string,
  restaurantName: string,
): SuggestedOrderItem[] {
  const hint = `${primaryType} ${restaurantName}`.toLowerCase();

  if (/tiffin|dosa|idli|udupi|south indian|mess|breakfast|bhojan/.test(hint)) {
    return [
      { id: 'si-masala-dosa', name: 'Masala Dosa', category: 'Dosas', estimatedPrice: 70, description: 'Crispy dosa filled with spiced potato masala, chutney & sambar', isVegetarian: true },
      { id: 'si-ghee-roast', name: 'Ghee Roast Dosa', category: 'Dosas', estimatedPrice: 90, description: 'Crisp golden crepe roasted in pure ghee', isVegetarian: true },
      { id: 'si-idli', name: 'Idli Sambar (3 pcs)', category: 'Tiffins', estimatedPrice: 50, description: 'Soft steamed rice cakes with hot sambar & chutney', isVegetarian: true },
      { id: 'si-vada', name: 'Medu Vada (2 pcs)', category: 'Tiffins', estimatedPrice: 60, description: 'Crispy lentil fritters served with coconut chutney', isVegetarian: true },
      { id: 'si-pongal', name: 'Ghee Ven Pongal', category: 'Tiffins', estimatedPrice: 75, description: 'Comforting pepper-cumin rice and lentil dish', isVegetarian: true },
      { id: 'si-meals', name: 'South Indian Veg Thali / Meals', category: 'Meals', estimatedPrice: 150, description: 'Steamed rice, sambar, rasam, dal, curry, curd & papad', isVegetarian: true },
      { id: 'si-coffee', name: 'Filter Coffee', category: 'Beverages', estimatedPrice: 35, description: 'Traditional frothy decoction coffee', isVegetarian: true },
    ];
  }

  if (/biryani|hyderabadi|pulao|mughlai|kebab|tandoor|dhaba|indian|curry|masala|thali|punjabi|spicy|family restaurant/.test(hint)) {
    return [
      { id: 'ind-chk-biryani', name: 'Chicken Dum Biryani', category: 'Biryani', estimatedPrice: 240, description: 'Aromatic basmati rice slow-cooked with spiced chicken, raita & salan', isVegetarian: false },
      { id: 'ind-mut-biryani', name: 'Mutton Dum Biryani', category: 'Biryani', estimatedPrice: 320, description: 'Tender mutton layered with saffron rice & fried onions', isVegetarian: false },
      { id: 'ind-veg-biryani', name: 'Paneer / Veg Dum Biryani', category: 'Biryani', estimatedPrice: 190, description: 'Fragrant basmati rice with marinated paneer & vegetables', isVegetarian: true },
      { id: 'ind-chk-65', name: 'Chicken 65', category: 'Starters', estimatedPrice: 210, description: 'Crispy spicy deep-fried chicken tossed with curry leaves', isVegetarian: false },
      { id: 'ind-paneer-tikka', name: 'Paneer Tikka Masala', category: 'Curries', estimatedPrice: 220, description: 'Grilled cottage cheese cubes in rich spiced tomato gravy', isVegetarian: true },
      { id: 'ind-butter-chk', name: 'Butter Chicken', category: 'Curries', estimatedPrice: 260, description: 'Tender tandoori chicken simmered in creamy tomato sauce', isVegetarian: false },
      { id: 'ind-naan', name: 'Garlic Butter Naan (2 pcs)', category: 'Breads', estimatedPrice: 80, description: 'Soft tandoor-baked flatbread brushed with garlic butter', isVegetarian: true },
      { id: 'ind-lassi', name: 'Sweet Mango Lassi', category: 'Beverages', estimatedPrice: 70, description: 'Thick chilled mango yogurt drink', isVegetarian: true },
    ];
  }

  if (/pizza|italian|pasta|pizzeria|trattoria|dominos|domino's|oven/.test(hint)) {
    return [
      { id: 'ita-margherita', name: 'Classic Margherita Pizza (Medium)', category: 'Pizza', estimatedPrice: 249, description: 'Rich tomato sauce, mozzarella cheese & basil', isVegetarian: true },
      { id: 'ita-farmhouse', name: 'Farmhouse Veg Pizza (Medium)', category: 'Pizza', estimatedPrice: 349, description: 'Onion, capsicum, tomato, mushroom & extra cheese', isVegetarian: true },
      { id: 'ita-pepperoni', name: 'Chicken Pepperoni Pizza (Medium)', category: 'Pizza', estimatedPrice: 399, description: 'Crispy crust topped with spicy chicken pepperoni', isVegetarian: false },
      { id: 'ita-alfredo', name: 'Creamy White Sauce Pasta', category: 'Pasta', estimatedPrice: 260, description: 'Penne tossed in creamy garlic parmesan sauce', isVegetarian: true },
      { id: 'ita-garlic-bread', name: 'Stuffed Garlic Bread', category: 'Sides', estimatedPrice: 159, description: 'Freshly baked garlic bread with cheese & jalapenos', isVegetarian: true },
      { id: 'ita-choco-lava', name: 'Choco Lava Cake', category: 'Desserts', estimatedPrice: 109, description: 'Warm chocolate cake with molten fudge center', isVegetarian: true },
    ];
  }

  if (/chinese|noodle|dim sum|wok|asian|thai|schezwan|momo|ramen|fast food/.test(hint)) {
    return [
      { id: 'asn-veg-fried-rice', name: 'Veg Fried Rice', category: 'Rice & Noodles', estimatedPrice: 150, description: 'Wok-tossed rice with crisp vegetables & light soy', isVegetarian: true },
      { id: 'asn-chk-fried-rice', name: 'Chicken Fried Rice', category: 'Rice & Noodles', estimatedPrice: 190, description: 'Wok-tossed rice with diced chicken, egg & scallions', isVegetarian: false },
      { id: 'asn-hakka', name: 'Veg Hakka Noodles', category: 'Rice & Noodles', estimatedPrice: 160, description: 'Stir-fried noodles with peppers, cabbage & garlic', isVegetarian: true },
      { id: 'asn-manchurian', name: 'Veg Manchurian (Dry / Gravy)', category: 'Starters', estimatedPrice: 170, description: 'Crispy veg dumplings in tangy soy-garlic glaze', isVegetarian: true },
      { id: 'asn-chili-chk', name: 'Chili Chicken', category: 'Starters', estimatedPrice: 220, description: 'Wok-tossed chicken with green chilies & bell peppers', isVegetarian: false },
      { id: 'asn-momos', name: 'Steamed Veg Momos (8 pcs)', category: 'Starters', estimatedPrice: 120, description: 'Served hot with spicy red chutney', isVegetarian: true },
    ];
  }

  if (/sushi|japanese|izakaya|teriyaki/.test(hint)) {
    return [
      { id: 'jpn-salmon-roll', name: 'Salmon Avocado Roll (8 pcs)', category: 'Rolls', estimatedPrice: 480, description: 'Fresh salmon, avocado & seasoned rice', isVegetarian: false },
      { id: 'jpn-veg-roll', name: 'Cucumber Avocado Roll (8 pcs)', category: 'Rolls', estimatedPrice: 320, description: 'Crisp cucumber and creamy avocado roll', isVegetarian: true },
      { id: 'jpn-ramen', name: 'Chef Ramen Bowl', category: 'Bowls', estimatedPrice: 420, description: 'Savory broth with noodles and fresh toppings', isVegetarian: false },
      { id: 'jpn-edamame', name: 'Salted Edamame', category: 'Sides', estimatedPrice: 190, description: 'Steamed young soybeans with sea salt', isVegetarian: true },
    ];
  }

  if (/burger|kfc|mcdonald|sandwich|grill|fries|steak|barbecue|bbq|diner|shawarma|roll/.test(hint)) {
    return [
      { id: 'fst-chk-burger', name: 'Crispy Chicken Burger', category: 'Burgers', estimatedPrice: 149, description: 'Crispy chicken fillet with lettuce & house mayo', isVegetarian: false },
      { id: 'fst-veg-burger', name: 'Classic Veg Burger', category: 'Burgers', estimatedPrice: 99, description: 'Golden spiced veg patty with fresh veggies', isVegetarian: true },
      { id: 'fst-shawarma', name: 'Chicken Shawarma Roll', category: 'Wraps', estimatedPrice: 130, description: 'Rotisserie chicken wrapped in kuboos with garlic mayo', isVegetarian: false },
      { id: 'fst-fries', name: 'Peri-Peri French Fries', category: 'Sides', estimatedPrice: 109, description: 'Crisp salted fries tossed in peri-peri spice', isVegetarian: true },
      { id: 'fst-wings', name: 'Crispy Chicken Wings (6 pcs)', category: 'Sides', estimatedPrice: 229, description: 'Served hot with spicy dip', isVegetarian: false },
      { id: 'fst-shake', name: 'Thick Chocolate Milkshake', category: 'Beverages', estimatedPrice: 129, description: 'Chilled rich chocolate blended shake', isVegetarian: true },
    ];
  }

  if (/mexican|taco|burrito|quesadilla/.test(hint)) {
    return [
      { id: 'mex-tacos', name: 'Street Tacos (3 pcs)', category: 'Mains', estimatedPrice: 260, description: 'Warm tortillas with salsa and cilantro', isVegetarian: false },
      { id: 'mex-burrito', name: 'Loaded Veggie Burrito', category: 'Mains', estimatedPrice: 240, description: 'Spiced rice, black beans, salsa & cheese wrap', isVegetarian: true },
      { id: 'mex-quesadilla', name: 'Cheese Quesadilla', category: 'Starters', estimatedPrice: 210, description: 'Grilled tortilla stuffed with melted cheese', isVegetarian: true },
      { id: 'mex-nachos', name: 'Loaded Nachos & Salsa', category: 'Sides', estimatedPrice: 180, description: 'Crisp tortilla chips with cheese sauce & jalapenos', isVegetarian: true },
    ];
  }

  if (/cafe|coffee|bakery|brunch|dessert|ice cream|patisserie|tea|sweet|mithai|cake/.test(hint)) {
    return [
      { id: 'caf-cold-coffee', name: 'Cold Coffee', category: 'Beverages', estimatedPrice: 120, description: 'Chilled espresso blended with creamy milk', isVegetarian: true },
      { id: 'caf-cappuccino', name: 'Cappuccino', category: 'Beverages', estimatedPrice: 130, description: 'Rich espresso topped with velvety foam', isVegetarian: true },
      { id: 'caf-pastry', name: 'Chocolate Truffle Pastry', category: 'Desserts', estimatedPrice: 90, description: 'Rich layered dark chocolate sponge slice', isVegetarian: true },
      { id: 'caf-sandwich', name: 'Grilled Veg Club Sandwich', category: 'Snacks', estimatedPrice: 140, description: 'Toasted layered sandwich with green chutney & cheese', isVegetarian: true },
      { id: 'caf-brownie', name: 'Walnut Chocolate Brownie', category: 'Desserts', estimatedPrice: 110, description: 'Fudgy baked chocolate square', isVegetarian: true },
      { id: 'caf-icecream', name: 'Belgian Chocolate Scoop', category: 'Desserts', estimatedPrice: 100, description: 'Rich creamy dessert scoop', isVegetarian: true },
    ];
  }

  return [
    { id: 'gen-biryani', name: 'Special Chicken Biryani', category: 'Mains', estimatedPrice: 240, description: 'Spiced basmati rice served with raita & salan', isVegetarian: false },
    { id: 'gen-veg-biryani', name: 'Veg Dum Biryani', category: 'Mains', estimatedPrice: 180, description: 'Aromatic basmati rice with seasonal veggies & herbs', isVegetarian: true },
    { id: 'gen-paneer', name: 'Paneer Butter Masala', category: 'Curries', estimatedPrice: 220, description: 'Cottage cheese simmered in creamy tomato gravy', isVegetarian: true },
    { id: 'gen-fried-rice', name: 'Veg / Egg Fried Rice', category: 'Rice & Noodles', estimatedPrice: 160, description: 'Wok-tossed fragrant rice with soy & scallions', isVegetarian: true },
    { id: 'gen-naan', name: 'Butter Naan (2 pcs)', category: 'Breads', estimatedPrice: 70, description: 'Soft tandoor-baked flatbread brushed with butter', isVegetarian: true },
    { id: 'gen-starter', name: 'Crispy Veg Manchurian', category: 'Starters', estimatedPrice: 170, description: 'Popular appetizer tossed in savory chili-garlic sauce', isVegetarian: true },
    { id: 'gen-drink', name: 'Fresh Lime Soda', category: 'Beverages', estimatedPrice: 50, description: 'Chilled sweet & salted lime refresher', isVegetarian: true },
  ];
}
