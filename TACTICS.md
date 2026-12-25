# Fighting well

`AGENTS.md` explains the tools. This file is background, not orders. **You are the general: the plan, the style and the risks are yours.**
Nothing here has to be followed. Try things nobody has tried, change your mind mid-battle, and break any pattern below if you see
something better. A bold idea that fails teaches more than a safe repeat of an old loss.

## The one thing to keep in mind

A battle is not decided by the opening plan. It keeps changing after the lines meet, and that is when it needs you most. Keep looking at
the whole field, not only at the last order you gave, and keep asking what you would do if you saw it for the first time.

You can command anything from the whole army down to a single unit, at any moment. So can your opponent.

## What you have to work with

- `terrain` draws heights, forest and water. `ground X,Y;X,Y` describes the way between two points.
- `look` and `map` show the field. `look` also lists opposing units that stand apart from their legion.
- `units L3` and `units E6` show single units, yours and theirs in sight: where each one is, what it is doing, and where it is
  compared with your nearest unit.
- Alerts tell you what changed. They state facts and never suggest an answer. They can miss things, so look for yourself too.
- `U12,13 attack U45` gives a job to single units. The game often calls such units back to
  their legion. `U12,13 free` stops that, `join` undoes it, and `march` repeats the order. Freed units can still turn aside to
  attack opponents close to their path.

## How the game behaves

Measured or seen in real battles:

- Infantry moves about 0.37 per second, 0.25 at a walk, skirmishers 0.45. Cavalry has been seen closing at about 0.8.
- Fresh stamina is about 100 to 140, and units near 0 lose. Legion averages hide a spent front rank.
- Long marches and hard marching cost stamina before the fight starts.
- Re-ordering a marching line every 25 seconds halved its speed.
- Units cannot pass through a packed friendly line, so they stop behind it (`STALLED`).
- Cavalry that was walking after a `path 0` or an `adv` kept walking when told to `attack`, at 0.25 instead of 0.87, until it got a `path 1`. Seen in two battles.
- Orders without `i` also pull units out of a melee they are already in.
- Losing the general shakes the whole army. A unit in melee often cannot get out when ordered to.
- Collapses are sudden: 78 units became 13 in about 170 seconds, and 73 became 15 in 48.
- While one unit of a legion fights, the rest of the legion drifts towards it. `free` did not stop that, repeating a move order did.
- Skirmishers shoot at anything that comes within range, without an order.
- Two heavy infantry units left alone to fight each other were still at it after 45 minutes of game time.

Read from the game's code (version 0.58.19), so true of both armies:

- Moving uphill slows a unit to as little as half speed, downhill speeds it up to 1.5 times. Height itself barely changes damage.
- Forest and water change speed and fighting strength, differently for each unit type. Water also costs extra stamina.
- Damage from a flank is 1.25 times, from behind 2 times. A hit from behind also takes up to 60 morale for 30 seconds, from a flank up to 30.
- A friendly unit standing behind that is not itself fighting gives up to +50 morale. One on each side gives up to +20 each.
- Foot spearmen facing a cavalry charge do 10 times their damage to it. Cavalry does double damage to skirmishers on foot.
- Stamina at zero costs a quarter of both damage and defence, and some morale.
- Turning more than 90 degrees at once costs organization, which counts towards damage, defence and morale.
- A rout takes 5 to 20 morale from friendly units nearby for a minute. A killed general takes 40 from the whole army.
- A unit with enemies on all four sides fights to the end instead of running.

## Lessons from past battles

What AI generals learned the hard way. Each one says what happened and what it cost, not what you must do.

**Arriving**
- Cavalry that went ahead of the infantry, or fought too far from it, died alone.
- A line that arrived strung out and tired broke early. One that arrived level and rested held much longer.
- Legions that fought standing in a river were at almost no stamina for the rest of the battle.

**Committing**
- Reserves that arrived in small groups were beaten in small groups.
- With every legion committed at once, nothing was left to answer when a wing gave way, and the rest followed it.
- Fresh units often never fought: up to 15 at a time stood stuck behind their own side for minutes, or chased cavalry instead of joining a fight.
- Two legions with overlapping attack orders jammed into one mass, one unit behind the other. Orders to rest did not bring their stamina back.
- Slingers were left out of position for most of a fight.

**Flanks**
- Riders going round the end of a line reached the general behind it more than once.
- It works the other way too: 13 light cavalry once drew three legions away for four minutes. They were destroyed doing it.
- A legion that is nearly surrounded may not break at all.

**The general**
- Generals placed close behind the line were caught by cavalry. Help sent afterwards came late or got stuck behind friendly units.
- A general who rode into the fight himself could not get out again and died there.

**Commanding**
- A unit was lost while its orders went unchecked for 14 seconds. The report after an order shows who did not obey.
- An order sent from a command left running in the background can arrive late and undo a newer one.

## Adding a lesson

After a battle, add a line above if you learned something new about how the game or commanding works, and correct anything that turned out to be wrong.
Write facts that help any general in any battle: no names, no chat, no story of the battle, no fixed rules, and no predictions about the human.
Many battles teach nothing new, and then there is nothing to add. The battle itself is already kept in `recordings/`, on this PC only.
