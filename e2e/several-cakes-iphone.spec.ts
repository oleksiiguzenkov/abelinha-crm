import { test } from '@playwright/test';
import { twoCakesTwoOrders } from './several-cakes-kit.ts';

test('two cakes, two orders', async ({ page }) => { await twoCakesTwoOrders(page, '390'); });
