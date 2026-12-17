import { test } from '@playwright/test';
import { listedLidl } from './listed-lidl.kit.ts';

test('iPhone: a listed product is found in Lidl by its name', async ({ page }) => { await listedLidl(page); });
