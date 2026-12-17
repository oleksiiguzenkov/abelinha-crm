import { test } from '@playwright/test';
import { listedLidl } from './listed-lidl.kit.ts';

test('iPhone: a listed product is found in Lidl by its name', async ({ page }) => { test.setTimeout(120_000); await listedLidl(page); });
