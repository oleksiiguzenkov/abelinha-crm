# Заказ без времени: только дата

## Request (owner, verbatim)

Screenshot from the live app: Абелінья asks «На котру годину?» for a new order. The owner answers «Та неважливо, постав будь-яку». She asks «На котру годину?» again.

> А нахера нам вообще время? И проверь, чтобы такая тупость не повторялась в других местах. Убери время совсем, нужна только дата. Будешь убирать, не забудь про верстку

## Intent

The kitchen plans by day, not by hour. A pickup time is noise that makes every order and every voice dialogue longer. Remove the time from the product completely: a person never enters it, sees it or is asked for it.

## Decided by the owner

1. Orders have a date only. No time anywhere: forms, order page, lists, calendar, «Сьогодні», shared cakes (bakes), merge preview, push reminders, Абелінья's questions, cards and answers, AI suggestions from chats.
2. Scope is the time only. Owner, after a first draft proposed auditing every other question: «Про такую тупость забудь, это касается только времени. Я сказал не важно, а Абелинья не способна осознать что нужно выставит дефолтное время. Но мы время убираем, оно больше не нужно». So «check other places» means: no other place in the app may still ask for, show or depend on a time. Other questions and required fields are out of scope.
3. The layout must be fixed where the time field and the time text are removed. No empty gaps or broken rows, on the laptop and on the iPhone.

## My calls

- **[call] Storage.** The `due_time` / `due_time_end` columns stay in the database, because rebuilding the tables is risky on live data. New and edited orders and bakes store an empty value there. Old values stay but are never read or shown. Nothing in the code takes a time as input any more: the domain input types drop `dueTime` / `dueTimeEnd`. A form or API body that still sends `dueTime` is ignored, not refused.
- **[call] Order within a day.** Lists that sorted by `due_date, due_time` now sort by `due_date, id` (creation order).
- **[call] AI from chats.** The agreement extraction no longer asks the model for a time and drops any time it returns. Matching and conflict rules between suggestions ignore time. The «(час не домовлено)» note goes away. Old stored suggestions that carry a time still load, and the time is ignored.
- **[call] Bakes.** Shared cakes lose their time and their time window («15:00–17:00»), shown as date only. Merging orders picks the earliest date.
- **[call] Reminders.** «Сьогодні видача: N» lists cake and weight with no time.
- **[call] Voice edit.** «Що змінити: дату, час, вагу…» drops «час». If she says «перенеси на 15:00», Абелінья answers honestly: «Час у замовленнях не ведемо — лише дату.» Nothing is changed, and she does not ask again.

## Data lifecycle

No new entities. Orders and bakes: create and edit no longer take a time. History events stop mentioning a time. Old history text that mentions a time is left as it was written. Erasure and backups are unchanged.

## Security, forms, operations

No new routes. The order form and the bake edit lose their time inputs. The existing Origin check, session and rate limits are unchanged. No migration runs on deploy, so a rollback to the previous image stays safe: old code reads an empty `due_time` and shows nothing, and the builder checks that the old code does not crash on an empty value.

## Edge cases

- An old order with a stored time shows no time anywhere.
- An empty `due_time` written by the new code is read by the old code after a rollback (check that `isValidTime` is not run on read).
- A chat suggestion created before the deploy carries a time and is accepted after it: no time is stored.
- Two orders on the same day keep a stable order (by id).
- An order card or tile that showed «дата · час» shows the date alone, with no stray « · » or «о».
- iPhone 390 px: the order form row that held date and time now holds the date alone and is not stretched oddly or leaving a gap. Screenshots at 1280 and 390 px of the new-order form, the order page, the orders list, the calendar, «Сьогодні», a bake page and the voice card.

## Out of scope

Dropping the database columns. Changing old history text. Any change to Абелінья's other questions or to other required fields (owner: «это касается только времени»).

Parallel: no
