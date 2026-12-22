import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canManageRestaurant,
  isSafeImageUrl,
  resolveUniqueSlug,
  slugifyRestaurantName,
} from '../src/lib/restaurant-access.ts';
import {
  createCategorySchema,
  createFoodItemSchema,
  createRestaurantSchema,
  toggleFoodAvailabilitySchema,
  updateCategorySchema,
  updateFoodItemSchema,
  updateRestaurantSchema,
} from '../src/lib/validation.ts';

describe('restaurant permissions & ownership isolation', () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const otherOwnerId = '22222222-2222-4222-8222-222222222222';

  it('allows RESTAURANT owner to manage their own restaurant', () => {
    assert.equal(canManageRestaurant({ id: ownerId, role: 'RESTAURANT' }, ownerId), true);
  });

  it('blocks RESTAURANT user from managing another owner restaurant', () => {
    assert.equal(canManageRestaurant({ id: otherOwnerId, role: 'RESTAURANT' }, ownerId), false);
  });

  it('blocks CUSTOMER and RIDER from managing any restaurant', () => {
    assert.equal(canManageRestaurant({ id: ownerId, role: 'CUSTOMER' }, ownerId), false);
    assert.equal(canManageRestaurant({ id: ownerId, role: 'RIDER' }, ownerId), false);
  });

  it('allows ADMIN to manage any restaurant', () => {
    assert.equal(canManageRestaurant({ id: otherOwnerId, role: 'ADMIN' }, ownerId), true);
  });
});

describe('slug generation & safe image URL helpers', () => {
  it('slugifies restaurant names cleanly', () => {
    assert.equal(slugifyRestaurantName('Napoli Hearth & Pizza!'), 'napoli-hearth-pizza');
    assert.equal(slugifyRestaurantName('   '), 'kitchen');
  });

  it('resolves duplicate slugs with numeric suffixes', () => {
    assert.equal(resolveUniqueSlug('Napoli Hearth', []), 'napoli-hearth');
    assert.equal(resolveUniqueSlug('Napoli Hearth', ['napoli-hearth']), 'napoli-hearth-2');
    assert.equal(
      resolveUniqueSlug('Napoli Hearth', ['napoli-hearth', 'napoli-hearth-2']),
      'napoli-hearth-3',
    );
  });

  it('permits safe local assets and https URLs while blocking dangerous schemes', () => {
    assert.equal(isSafeImageUrl(''), true);
    assert.equal(isSafeImageUrl('/src/assets/images/rest_napoli_hearth_1797921891569.jpg'), true);
    assert.equal(isSafeImageUrl('https://cdn.example.com/dish.jpg'), true);
    assert.equal(isSafeImageUrl('/src/assets/images/../../secret.env'), false);
    assert.equal(isSafeImageUrl('javascript:alert(1)'), false);
    assert.equal(isSafeImageUrl('data:text/html,<script>alert(1)</script>'), false);
  });
});

describe('restaurant Zod validation schemas', () => {
  const validRestaurant = {
    name: 'Copper Oven',
    cuisine: 'Italian',
    description: 'Neapolitan pizza and seasonal salads.',
    imageUrl: '/src/assets/images/rest_napoli_hearth_1797921891569.jpg',
    phoneNumber: '+1 512 555 0140',
    addressLine: '500 Congress Ave',
    city: 'Austin',
    postalCode: '78701',
    latitude: 30.2672,
    longitude: -97.7431,
    isOpen: true,
    avgPrepTimeMinutes: 22,
    deliveryFee: 2.99,
  };

  it('accepts valid restaurant create payloads', () => {
    const res = createRestaurantSchema.safeParse(validRestaurant);
    assert.equal(res.success, true);
  });

  it('rejects client-supplied ownerId or id on restaurant creation', () => {
    assert.equal(
      createRestaurantSchema.safeParse({
        ...validRestaurant,
        ownerId: '11111111-1111-4111-8111-111111111111',
      }).success,
      false,
    );
    assert.equal(
      createRestaurantSchema.safeParse({
        ...validRestaurant,
        id: '11111111-1111-4111-8111-111111111111',
      }).success,
      false,
    );
  });

  it('rejects negative delivery fees, out-of-range coordinates, and unsafe image URLs', () => {
    assert.equal(createRestaurantSchema.safeParse({ ...validRestaurant, deliveryFee: -1 }).success, false);
    assert.equal(createRestaurantSchema.safeParse({ ...validRestaurant, latitude: 120 }).success, false);
    assert.equal(createRestaurantSchema.safeParse({ ...validRestaurant, longitude: -200 }).success, false);
    assert.equal(
      createRestaurantSchema.safeParse({
        ...validRestaurant,
        imageUrl: 'javascript:alert(1)',
      }).success,
      false,
    );
  });

  it('validates partial restaurant updates and blocks ownerId override', () => {
    assert.equal(updateRestaurantSchema.safeParse({ isOpen: false, deliveryFee: 0 }).success, true);
    assert.equal(
      updateRestaurantSchema.safeParse({ ownerId: '22222222-2222-4222-8222-222222222222' }).success,
      false,
    );
  });
});

describe('menu category & food item Zod validation', () => {
  it('validates menu category create and update payloads', () => {
    assert.equal(createCategorySchema.safeParse({ name: 'Wood-Fired Pizzas', displayOrder: 1 }).success, true);
    assert.equal(createCategorySchema.safeParse({ name: 'X' }).success, false);
    assert.equal(createCategorySchema.safeParse({ name: 'Starters', displayOrder: -2 }).success, false);
    assert.equal(updateCategorySchema.safeParse({ name: 'Main Plates', isActive: false }).success, true);
  });

  it('accepts valid food items with strict decimal pricing', () => {
    const parsed = createFoodItemSchema.safeParse({
      name: 'Margherita Classica',
      description: 'San Marzano tomatoes, mozzarella, basil.',
      category: 'Wood-Fired Pizzas',
      imageUrl: '/src/assets/images/rest_napoli_hearth_1797921891569.jpg',
      price: 16.5,
      isVegetarian: true,
      isAvailable: true,
      preparationTimeMinutes: 14,
      displayOrder: 1,
    });
    assert.equal(parsed.success, true);
  });

  it('rejects zero, negative, excessive, or >2 decimal prices', () => {
    const base = { name: 'Taco Trio', category: 'Tacos' };
    assert.equal(createFoodItemSchema.safeParse({ ...base, price: 0 }).success, false);
    assert.equal(createFoodItemSchema.safeParse({ ...base, price: -9.99 }).success, false);
    assert.equal(createFoodItemSchema.safeParse({ ...base, price: 15000 }).success, false);
    assert.equal(createFoodItemSchema.safeParse({ ...base, price: 12.345 }).success, false);
  });

  it('blocks restaurantId override and invalid URLs on food item updates', () => {
    assert.equal(
      updateFoodItemSchema.safeParse({
        restaurantId: '11111111-1111-4111-8111-111111111111',
      }).success,
      false,
    );
    assert.equal(
      updateFoodItemSchema.safeParse({
        imageUrl: 'data:text/html;base64,PHNjcmlwdD4=',
      }).success,
      false,
    );
    assert.equal(toggleFoodAvailabilitySchema.safeParse({ isAvailable: false }).success, true);
    assert.equal(toggleFoodAvailabilitySchema.safeParse({ isAvailable: 'no' }).success, false);
  });
});
