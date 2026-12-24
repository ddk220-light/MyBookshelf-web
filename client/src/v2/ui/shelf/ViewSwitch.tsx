import { useMessages } from '../../i18n';
import { ListViewGlyph, ShelfViewGlyph } from '../home/homeIcons';

export type ShelfView = 'shelf' | 'list';

export function ViewSwitch({ view, onChange }: { view: ShelfView; onChange: (view: ShelfView) => void }) {
  const m = useMessages();
  return <div className="view-toggle" role="group" aria-label={m.shelf.view}>
    <button type="button" aria-label={m.shelf.shelfView} aria-pressed={view === 'shelf'} onClick={() => onChange('shelf')}><ShelfViewGlyph /></button>
    <button type="button" aria-label={m.shelf.listView} aria-pressed={view === 'list'} onClick={() => onChange('list')}><ListViewGlyph /></button>
  </div>;
}
