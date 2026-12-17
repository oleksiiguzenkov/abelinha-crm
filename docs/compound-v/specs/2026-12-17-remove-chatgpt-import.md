# Remove the ChatGPT import; close the remaining price cases on the product form

## Request (owner, 2026-12-17)
> Мне нужно будет разгрести общение жены с chatGPT, чтобы выкачать рецепты и ингредиенты, но массив данных очень большой, поэтому буду просить тебя это сделать. Получается тот функционал, что в проекте по выгрузке данных из chatGPT не нужен. Убери его пока данные готовятся

Earlier request the second part belongs to:
> Выложи код, а потом проверяй и исправляй, если что-то найдешь

Decided by the owner: the import goes. The processing of the chats happens later, outside the CRM, when the owner hands over the data.

## Part 1. Remove the import
- Gone: the item «Імпорт рецептів з ChatGPT» on «Ще», the button «Імпорт з ChatGPT» on «Рецепти», the page and routes /more/import (an old link answers with the usual «not found» page), src/domain/importChatgpt.ts, the AI method, its schema and prompt, the fakes for it, the sentences in OPERATOR.md and DESIGN.md.
- Stays: `missingRecipes` (marks cakes without a recipe on «Рецепти») moves to the recipe code; recipes already stored, their steps, times and videos; AI usage rows with the task 'import' still show in the cost overview without an error.
- The Recipes page keeps a sensible header without the button; no empty space or dead link is left on either page.
- My call: no database migration.

## Part 2. Price cases (review 1 of run 20261217-094140-run, F1–F7)
Rule: the price, pack and unit in the form always come from one source and belong to the chosen shop; what she typed or cleared stays; what is saved is what she saw.
- F1 also for a product whose own shop is Lidl. F2 a Lidl item without a price clears the previous item's price. F3 an equal price does not hide a different pack. F4 a returned price returns with its own pack and unit, or not at all when she changed the pack (then the line says so). F5, F6 the line always names the real reason and the current shop. F7 the first tap on «Зберегти» works after a new shop name was typed.

## Out of scope
Reading the ChatGPT chats; any new import.

Parallel: no
