# Recipe form changes

Date: 2026-12-11 · Depth: light · Builds on: docs/compound-v/specs/2026-12-11-abelinha-crm.md (recipes), docs/compound-v/specs/2026-12-11-openai-lidl-photos-slices.md (lidl.pt photos)

## Request (owner, verbatim)
На странице создания рецепта
1) ты создал ограниченное количество айтемов, которые можно использовать в рецепте
2) убери инпуты Випікання і Збирання
3) в селекторе ингредиентов нужно показівать изображения из Лидла и иметь возможность как-то добавить новій айтем в селектор
4) Инпут НАЗВА в мобилке никогда не будет вмещать названия - исправь

## What changes
1. **Ingredient rows are unlimited.**
   - «+ Додати інгредієнт» adds a row, and each row has a remove (×) button.
   - Rows can be reordered, or at least keep their order.
   - Without JS, the form still saves, for example with one spare empty row plus «Зберегти і додати ще».
2. **Removed from the form:** «Випікання» and «Збирання» (bake and assembly minutes).
   - Stored values are kept, but nothing in pricing depends on them any more, since the oven was removed earlier.
   - Anything else that used them, such as calendar work time, falls back gracefully and loses the field. List where they were used.
3. **Ingredient picker:**
   - It is a searchable picker, not a plain <select>, and each product shows its photo: the chosen lidl.pt photo or her own upload, with a neutral placeholder when there is none. It shows the Ukrainian name, plus the Portuguese receipt name if known.
   - **Add a new product inline:** «+ Новий продукт "<typed text>"» creates a product with the name, unit (г/мл/шт) and optional package size and price, without leaving the recipe. The new product then gets a lidl.pt photo through the existing background photo search.
   - It works on phone and laptop, with the keyboard and with accessible labels.
4. **Name field on mobile:** «Назва» spans the full width and auto-grows as a textarea-like field (or wraps), so a long name is fully visible. Check other long-name fields too, such as the product name, cake name and order notes.

## Out of scope
Recipe pricing logic beyond removing the minutes fields.
