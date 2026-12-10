/**
 * Catalogue texts in the interface language. The catalogue (`catalog.ts`,
 * `tweaks.ts`) keeps its English texts, which the list compiler, reports to
 * list maintainers and the tests read; the UI shows them through these
 * functions, which look up `list_<id>_name` / `_desc`, `listgroup_<category>_name`, `tweak_<id>_title` /
 * `_desc`, `tweakgroup_<id>` and `report_note_<owner>` (ids with `-` as `_`).
 * A text without a message (a proper name such as “EasyList”) is shown as
 * written. `tests/i18n.test.ts` checks that the English messages match the
 * catalogue.
 */
import { tOr } from '../i18n';
import { CATEGORY_LABELS, type FilterList, type ReportTracker } from './catalog';
import type { Tweak, TweakGroup } from './tweaks';

const keyPart = (id: string) => id.replace(/-/g, '_');

export const listNameKey = (id: string) => `list_${keyPart(id)}_name`;
export const listDescriptionKey = (id: string) => `list_${keyPart(id)}_desc`;
export const trackerNoteKey = (tracker: ReportTracker) => `report_note_${keyPart(tracker.repo.split('/')[0]!.toLowerCase())}`;
export const listGroupKey = (category: FilterList['category']) => `listgroup_${category}_name`;
export const tweakTitleKey = (id: string) => `tweak_${keyPart(id)}_title`;
export const tweakDescriptionKey = (id: string) => `tweak_${keyPart(id)}_desc`;
export const tweakGroupKey = (id: string) => `tweakgroup_${keyPart(id)}`;

export const listName = (list: Pick<FilterList, 'id' | 'name'>) => tOr(listNameKey(list.id), list.name);
export const listDescription = (list: Pick<FilterList, 'id' | 'description'>) => tOr(listDescriptionKey(list.id), list.description);
/** A filter-list category as a heading (“Privacy” for trackers). */
export const listGroupName = (category: FilterList['category']) => tOr(listGroupKey(category), CATEGORY_LABELS[category]);
/** What to know before filing with a tracker, if anything. */
export const trackerNote = (tracker: ReportTracker | undefined) =>
  tracker?.note ? tOr(trackerNoteKey(tracker), tracker.note) : undefined;

export const tweakTitle = (tweak: Pick<Tweak, 'id' | 'title'>) => tOr(tweakTitleKey(tweak.id), tweak.title);
export const tweakDescription = (tweak: Pick<Tweak, 'id' | 'description'>) => tOr(tweakDescriptionKey(tweak.id), tweak.description);
export const tweakGroupName = (group: Pick<TweakGroup, 'id' | 'name'>) => tOr(tweakGroupKey(group.id), group.name);
