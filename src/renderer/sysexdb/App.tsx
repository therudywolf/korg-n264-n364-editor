import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { CatalogAction, CatalogView, Query, Reply, Request } from '../../main/sysexdb/catalog';
import type { Kind } from '../../shared/sysexdb/synthetic';
import { Art, Icon } from './Art';

declare const __CATALOG_WORKER__: string;
type Selection = NonNullable<CatalogView['selected']>;
type Success = Exclude<Selection['result'], { state: 'reject' }>;
type DialogKind = 'details' | 'import' | 'remove' | 'edit' | null;
const desktop = window.catalogHost;
const dialogTitles = {
  details: 'Подробности проверки',
  import: 'Импорт в библиотеку',
  remove: 'Удалить из библиотеки?',
  edit: 'Открыть в редакторе?',
};
const notices: Record<NonNullable<CatalogView['notice']>, string> = {
  imported: 'Банк добавлен в библиотеку',
  removed: 'Банк удалён из библиотеки',
  expired: desktop
    ? 'Срок подтверждения истёк. Проверка обновлена. Подтверди действие ещё раз.'
    : 'Время импорта истекло. Проверка обновлена.',
  opened: 'Документ открыт в отдельном окне редактора.',
  'open-failed': 'Не удалось открыть документ. Повтори попытку из карточки банка.',
};
const kinds: Record<Kind, string> = {
  program: 'Program',
  combination: 'Combi',
  pair: 'Program + Combi',
  'all-data': 'All-Data',
};
const warnings: Record<Success['warnings'][number], string> = {
  'programs-not-included': 'В наборе нет программ, на которые могут ссылаться комбинации.',
  'opaque-companion': 'Дополнительный кадр 0x56 пропущен. Виден только раздел All-Data.',
  'shared-model-id': 'Код модели 0x35 встречается и у других синтезаторов Korg.',
  'checksum-unverified':
    'Правило контрольной суммы Korg не подтверждено. SHA-256 сверяет файл с карточкой.',
};
const initial: Query = { source: 'catalog', model: 'N264', kind: 'all', search: '', page: 1 };
const bytes = (n: number) => n.toLocaleString('ru-RU') + ' байт';
const num = (n: number) => String(n).padStart(2, '0');

function Search({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <div className="search">
      <Icon name="search" size={17} />
      <input
        type="search"
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(event) => change(event.currentTarget.value)}
        maxLength={70}
      />
      {value && (
        <button aria-label={'Очистить поле «' + label + '»'} onClick={() => change('')}>
          <Icon name="close" size={16} />
        </button>
      )}
    </div>
  );
}

function Dialog({
  close,
  title,
  children,
}: {
  close: () => void;
  title: string;
  children: ReactNode;
}) {
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={element}
      onCancel={close}
      aria-labelledby="modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="dialog-content">
        <div className="line">
          <h2 id="modal-title">{title}</h2>
          <button className="icon-btn" onClick={close} aria-label="Закрыть">
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function rejection(result: Selection['result']) {
  if (result.state !== 'reject') return '';
  switch (result.reason) {
    case 'integrity':
      return 'SHA-256 файла не совпадает с карточкой. Целостность данных не подтверждена.';
    case 'header':
      return 'Заголовок банка повреждён. Файл отклонён целиком, частичный импорт исключён.';
    case 'wrong-device':
      return 'Код устройства не совпадает с выбранной моделью.';
    case 'packing':
      return 'При обратной упаковке данные изменились.';
    case 'frame-size':
    case 'size':
      return 'Длина файла или одного из кадров не соответствует формату.';
    default:
      return 'Строгая проверка SysEx завершилась с ошибкой. Импорт заблокирован.';
  }
}

function Details({ selected }: { selected: Selection }) {
  const { item, sha256, result } = selected;
  return (
    <>
      <p>{item.description}</p>
      <dl className="facts">
        <dt>Модель</dt>
        <dd>Korg {item.model}</dd>
        <dt>Номер в каталоге</dt>
        <dd>#{item.id}</dd>
        <dt>Формат</dt>
        <dd>.syx · {kinds[item.kind]}</dd>
        <dt>Размер</dt>
        <dd>{bytes(item.size)}</dd>
        <dt>Сообщения</dt>
        <dd>
          {item.messageCount} · канал {item.channel + 1}
        </dd>
        <dt>Структура</dt>
        <dd>
          {result.state !== 'reject'
            ? 'Проверена'
            : result.reason === 'integrity'
              ? 'Не проверялась'
              : 'Ошибка'}
        </dd>
      </dl>
      <div className="hash">
        SHA-256 в карточке<code>{sha256}</code>
      </div>
      {result.state === 'reject' ? (
        <p className="bad">{rejection(result)}</p>
      ) : (
        <ul className="warnings">
          {result.warnings.map((value) => (
            <li key={value}>{warnings[value]}</li>
          ))}
        </ul>
      )}
    </>
  );
}

function Patches({ result }: { result: Success }) {
  const [sectionIndex, setSection] = useState(0);
  const [bank, setBank] = useState(0);
  const [term, setTerm] = useState('');
  const query = term.trim().toLowerCase();
  const section = result.sections[sectionIndex];
  const patches = section.names
    .map((name, index) => ({
      name,
      slot: (index < 100 ? 'A' : 'B') + num(index % 100),
      index,
    }))
    .filter((p) =>
      query
        ? (p.slot + ' ' + p.name).toLowerCase().includes(query)
        : Math.floor(p.index / 100) === bank,
    );
  return (
    <section className="patches" aria-label="Патчи">
      <div className="tools">
        <div className="sections" role="group" aria-label="Раздел">
          {result.sections.map((entry, i) => (
            <button
              key={entry.kind}
              aria-pressed={sectionIndex === i}
              onClick={() => setSection(i)}
            >
              {kinds[entry.kind]}
              <span className="count">{entry.count}</span>
            </button>
          ))}
        </div>
        <div className="patch-filters">
          <div className="bank-switch">
            <span>Банк</span>
            <div className="seg" role="group" aria-label="Банк">
              {['A', 'B'].map((name, i) => (
                <button
                  key={name}
                  onClick={() => {
                    setTerm('');
                    setBank(i);
                  }}
                  aria-label={'Банк ' + name}
                  aria-pressed={!query && i === bank}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>
          <Search label="Поиск патча" value={term} change={setTerm} />
        </div>
      </div>
      {query && (
        <div className="matches" role="status">
          Найдено в A и B · {patches.length}
        </div>
      )}
      {patches.length ? (
        <ul
          key={section.kind + bank + term}
          className="patch-list"
          aria-label={kinds[section.kind]}
          tabIndex={0}
        >
          {patches.map((p) => (
            <li key={p.slot}>
              <span>{p.slot}</span>
              {p.name}
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty small">
          <span>Патчи не найдены</span>
          <button onClick={() => setTerm('')}>Очистить поиск</button>
        </div>
      )}
    </section>
  );
}

function Inspector({
  selected,
  library,
  canEdit,
  opening,
  show,
  refresh,
  openLibrary,
  back,
}: {
  selected: Selection;
  library: boolean;
  canEdit: boolean;
  opening: boolean;
  show: (modal: DialogKind) => void;
  refresh: () => void;
  openLibrary: () => void;
  back: () => void;
}) {
  const { item, result } = selected;
  const rejected = result.state === 'reject';
  const inspectOnly = result.state === 'inspect';
  return (
    <>
      <button className="back" onClick={back}>
        <Icon name="back" size={16} />К списку
      </button>
      <section className="hero">
        <Art id={item.id} />
        <div className="hero-copy">
          <div className="eyebrow">
            <span>{item.model}</span>
            <b>/</b>
            {kinds[item.kind]}
          </div>
          <h1>{item.title}</h1>
          <p>{item.description}</p>
          <div className="stats">
            <span>
              <Icon name="file" size={16} />
              {bytes(item.size)}
            </span>
            <span>
              <Icon name="layers" size={16} />
              {item.messageCount === 1 ? '1 сообщение' : '2 сообщения'}
            </span>
            <span>
              <Icon name="channel" size={16} />
              Канал {item.channel + 1}
            </span>
          </div>
        </div>
      </section>
      <div className="status-bar">
        <button
          className={'report ' + (rejected ? 'bad' : '')}
          onClick={() => show('details')}
          aria-label="Подробности проверки"
        >
          <Icon name={rejected ? 'warn' : 'shield'} size={19} />
          {rejected ? 'Ошибка проверки' : 'Структура и SHA-256 проверены'}
          <Icon name="info" size={15} />
        </button>
        {inspectOnly && (
          <span className="read-only">
            <Icon name="eye" />
            Только просмотр
          </span>
        )}
        {(result.state === 'eligible' || result.state === 'saved') && (
          <div className="bank-actions">
            {result.state === 'eligible' ? (
              <button className={canEdit ? 'secondary' : 'primary'} onClick={() => show('import')}>
                <Icon name="plus" />В библиотеку
              </button>
            ) : library ? (
              <button className="secondary danger" onClick={() => show('remove')}>
                <Icon name="trash" size={16} />
                Удалить
              </button>
            ) : (
              <button className="secondary" onClick={openLibrary}>
                <Icon name="check" />В библиотеке
                <Icon name="next" size={14} />
              </button>
            )}
            {canEdit && (
              <button className="primary" disabled={opening} onClick={() => show('edit')}>
                <Icon name="file" />
                {opening ? 'Открываем…' : 'Открыть в редакторе'}
              </button>
            )}
          </div>
        )}
      </div>
      {rejected ? (
        <section className="empty error" role="alert">
          <Icon name="warn" size={32} />
          <h2>Импорт заблокирован</h2>
          <p>{rejection(result)}</p>
          <button className="secondary" onClick={refresh}>
            <Icon name="refresh" size={16} />
            Проверить заново
          </button>
        </section>
      ) : (
        <>
          {result.warnings
            .filter((w) => w === 'programs-not-included' || w === 'opaque-companion')
            .map((w) => (
              <p className="inline-warning" key={w}>
                <Icon name="info" size={16} />
                {warnings[w]}
              </p>
            ))}
          <Patches result={result} />
        </>
      )}
    </>
  );
}

function App() {
  const [query, setQuery] = useState(initial);
  const [view, setView] = useState<CatalogView | null>(null);
  const [pending, setPending] = useState<CatalogAction['action'] | null>('browse');
  const busy = pending !== null;
  const opening = pending === 'edit';
  const [failed, setFailed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [modal, setModal] = useState<DialogKind>(null);
  const [notice, setNotice] = useState<CatalogView['notice']>();
  const sequence = useRef(0);
  const dispatch = useRef<(request: Request) => void>();
  const active = useRef<Request | null>(null);
  function send(command: CatalogAction) {
    if (active.current?.command.action === 'edit') return;
    setPending(command.action);
    setFailed(false);
    setModal(null);
    setNotice(undefined);
    const request: Request = { serial: ++sequence.current, command };
    active.current = request;
    dispatch.current?.(request);
  }
  useEffect(() => {
    function receive({ serial, view: next }: Reply) {
      if (serial !== active.current?.serial) return;
      active.current = null;
      setView(next);
      setFailed(!next);
      setPending(null);
      if (!next) return;
      setQuery((prev) => ({ ...prev, page: next.page, selected: next.selected?.item.id }));
      setNotice(next.notice);
      if (next.notice === 'removed') setMobile(false);
    }

    let dispose: (() => void) | undefined;
    if (desktop) {
      dispatch.current = async (request) => {
        try {
          const reply = await desktop.dispatch(request);
          if (reply.serial === request.serial) receive(reply);
          else receive({ serial: request.serial, view: null });
        } catch {
          receive({ serial: request.serial, view: null });
        }
      };
    } else {
      const url = URL.createObjectURL(new Blob([__CATALOG_WORKER__], { type: 'text/javascript' }));
      const host = new Worker(url);
      dispatch.current = (request) => host.postMessage(request);
      host.onmessage = ({ data }: { data: Reply }) => receive(data);
      host.onerror = () => {
        if (active.current) receive({ serial: active.current.serial, view: null });
      };
      dispose = () => {
        host.terminate();
        URL.revokeObjectURL(url);
      };
    }
    send({ action: 'browse', query: initial });
    return () => {
      active.current = null;
      dispatch.current = undefined;
      dispose?.();
    };
  }, []);
  useEffect(() => {
    if (!notice || notice === 'expired' || notice === 'open-failed') return;
    const timer = setTimeout(() => setNotice(undefined), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  function browse(change: Partial<Query>) {
    const next = { ...query, selected: undefined, ...change };
    setQuery(next);
    send({ action: 'browse', query: next });
  }
  function navigate(source: Query['source']) {
    setMobile(false);
    browse({ source, search: '', kind: 'all', page: 1 });
  }
  const library = query.source === 'library';
  const selection = view?.selected;
  const editTicket =
    desktop &&
    selection &&
    selection.item.kind !== 'all-data' &&
    (selection.result.state === 'eligible' || selection.result.state === 'saved')
      ? view?.editTicket
      : undefined;
  function lockWhileOpening(el: HTMLElement | null) {
    if (el) el.inert = opening;
  }
  const clear = () => browse({ search: '', kind: 'all', page: 1 });
  const filtered = !!query.search || query.kind !== 'all';
  const locked = failed || busy;
  return (
    <div className={'shell ' + (mobile ? 'mobile-preview' : '')}>
      <header ref={lockWhileOpening}>
        <div className="brand">
          <div className="mark" aria-hidden="true">
            {[10, 22, 32, 18, 26, 13].map((h, i) => (
              <i key={i} style={{ height: h }} />
            ))}
          </div>
          N-Series<span>SysEx</span>
        </div>
        <nav aria-label="Режим">
          <button aria-pressed={!library} onClick={() => navigate('catalog')}>
            <Icon name="grid" />
            Каталог
          </button>
          <button aria-pressed={library} onClick={() => navigate('library')}>
            <Icon name="library" />
            Библиотека<span className="count">{view?.librarySize ?? 0}</span>
          </button>
        </nav>
        <div className="offline">
          <i />
          Автономно
        </div>
      </header>
      <div className="workspace">
        <aside ref={lockWhileOpening}>
          <div className="line">
            <h2>{library ? 'Моя библиотека' : 'Каталог банков'}</h2>
            <span className="count">{view?.total ?? 0}</span>
          </div>
          <div className="models seg" role="group" aria-label="Модель Korg">
            {(['N264', 'N364'] as const).map((model) => (
              <button
                key={model}
                aria-pressed={query.model === model}
                onClick={() => browse({ model, page: 1, search: '', kind: 'all' })}
              >
                Korg {model}
              </button>
            ))}
          </div>
          <div className="line filters">
            <Search
              label="Поиск банка"
              value={query.search}
              change={(search) => browse({ search, page: 1 })}
            />
            <label
              className={'filter ' + (query.kind !== 'all' ? 'active' : '')}
              title={query.kind === 'all' ? 'Тип файла' : kinds[query.kind]}
            >
              <Icon name="sliders" size={19} />
              <select
                aria-label="Тип файла"
                value={query.kind}
                onChange={(event) =>
                  browse({ kind: event.currentTarget.value as Query['kind'], page: 1 })
                }
              >
                <option value="all">Все типы</option>
                {Object.entries(kinds).map(([key, title]) => (
                  <option key={key} value={key}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {query.kind !== 'all' && (
            <button className="chip" onClick={() => browse({ kind: 'all', page: 1 })}>
              {kinds[query.kind]}
              <Icon name="close" size={14} />
            </button>
          )}
          <div
            className="file-list"
            key={[query.page, query.model, query.source].join('-')}
            aria-label="Список банков"
          >
            {view?.rows.map((item) => (
              <button
                key={item.id}
                className="row"
                aria-pressed={selection?.item.id === item.id}
                onClick={() => {
                  setMobile(true);
                  browse({ selected: item.id });
                }}
              >
                <Art small id={item.id} />
                <span className="name">
                  {item.title}
                  <small>
                    {kinds[item.kind]}
                    <b>·</b>
                    {(item.size / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} КБ
                  </small>
                </span>
                {item.variant.startsWith('bad') ? (
                  <span className="bad" aria-label="Пример с ошибкой" title="Пример с ошибкой">
                    <Icon name="warn" size={16} />
                  </span>
                ) : item.saved && !library ? (
                  <span aria-label="В библиотеке" title="В библиотеке">
                    <Icon name="check" />
                  </span>
                ) : (
                  <Icon name="next" size={16} />
                )}
              </button>
            ))}
            {!locked && !view?.rows.length && (
              <div className="empty small">
                <Icon name={filtered ? 'search' : 'library'} size={26} />
                <span>
                  {filtered ? 'Банки не найдены' : 'Здесь пока нет банков ' + query.model}
                </span>
                <button onClick={filtered ? clear : () => navigate('catalog')}>
                  {filtered ? 'Сбросить фильтры' : 'Перейти в каталог'}
                </button>
              </div>
            )}
            {failed && (
              <button className="secondary" onClick={() => location.reload()}>
                Перезапустить каталог
              </button>
            )}
          </div>
          {view && view.pages > 1 && (
            <div className="pagination">
              <button
                className="icon-btn"
                aria-label="Назад"
                disabled={view.page <= 1}
                onClick={() => browse({ page: view.page - 1 })}
              >
                <Icon name="back" size={16} />
              </button>
              <span>
                Страница <strong>{view.page}</strong> из {view.pages}
              </span>
              <button
                className="icon-btn"
                aria-label="Далее"
                disabled={view.page >= view.pages}
                onClick={() => browse({ page: view.page + 1 })}
              >
                <Icon name="next" size={16} />
              </button>
            </div>
          )}
        </aside>

        <main aria-busy={busy}>
          {failed ? (
            <div className="empty" role="alert">
              <h2>Проверка недоступна</h2>
              <p>
                {desktop
                  ? 'Нет ответа от локального каталога. Попробуй обновить список банков.'
                  : 'Открой локальный файл в актуальном Chrome или Edge с поддержкой Web Crypto.'}
              </p>
              <button
                className="secondary"
                onClick={() => (desktop ? browse({ selected: query.selected }) : location.reload())}
              >
                {desktop ? 'Обновить список' : 'Перезапустить'}
              </button>
            </div>
          ) : selection ? (
            <div
              className="inspector"
              key={selection.item.id + query.source}
              ref={(el) => {
                if (el) el.inert = busy;
              }}
            >
              <Inspector
                selected={selection}
                library={library}
                canEdit={!!editTicket}
                opening={opening}
                show={setModal}
                back={() => setMobile(false)}
                refresh={() => browse({ selected: selection.item.id })}
                openLibrary={() => {
                  browse({
                    source: 'library',
                    page: 1,
                    kind: 'all',
                    search: '',
                    selected: selection.item.id,
                  });
                }}
              />
            </div>
          ) : (
            <div className="empty">
              <Icon name={library ? 'library' : 'search'} size={36} />
              <h2>
                {busy
                  ? 'Проверяем данные…'
                  : filtered
                    ? 'Нет результатов'
                    : library
                      ? view?.librarySize
                        ? 'Нет банков для ' + query.model
                        : 'Библиотека пуста'
                      : 'Нет банков'}
              </h2>
              {!busy && (
                <p>
                  {filtered
                    ? 'Попробуй другое название или сбрось фильтры.'
                    : 'Добавь банк из каталога или выбери другую модель.'}
                </p>
              )}
              {!busy && (
                <button
                  className="secondary"
                  onClick={filtered ? clear : () => navigate('catalog')}
                >
                  {filtered ? 'Сбросить фильтры' : 'К каталогу'}
                </button>
              )}
            </div>
          )}
        </main>
      </div>
      <footer>
        <span>
          <Icon name="layers" size={14} />
          Синтетические данные
        </span>
        <span>
          {library
            ? 'Копии исчезнут при закрытии или перезагрузке окна'
            : 'SysexDB · Библиотека только в этом окне'}
        </span>
        <span>
          <Icon name="power" size={14} />
          MIDI отключён
        </span>
      </footer>
      {notice && (
        <div
          className={'toast' + (notice === 'open-failed' ? ' toast-error' : '')}
          role={notice === 'open-failed' ? 'alert' : 'status'}
        >
          <Icon
            name={notice === 'open-failed' ? 'warn' : notice === 'expired' ? 'info' : 'check'}
          />
          {notices[notice]}
          <button onClick={() => setNotice(undefined)} aria-label="Скрыть уведомление">
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {modal && selection && !locked && (
        <Dialog close={() => setModal(null)} title={dialogTitles[modal]}>
          {modal === 'details' ? (
            <Details selected={selection} />
          ) : (
            <>
              <div className="confirm-card">
                <Art small id={selection.item.id} />
                <span className="name">
                  {selection.item.title}
                  <small>
                    {selection.item.model} · {kinds[selection.item.kind]}
                  </small>
                </span>
              </div>
              <p>
                {modal === 'edit'
                  ? 'Копия банка откроется для редактирования в отдельном окне без MIDI. Исходная библиотека не изменится. Сохранить копию в файл .syx можно вручную.'
                  : modal === 'import'
                    ? 'Копия останется в этом окне до его закрытия или перезагрузки. Библиотека редактора и инструмент не изменятся.'
                    : 'Удалится только локальная копия. Исходный набор останется в каталоге.'}
              </p>
              <div className="actions">
                <button className="secondary" onClick={() => setModal(null)}>
                  Отмена
                </button>
                {modal === 'edit' && editTicket && (
                  <button
                    className="primary"
                    onClick={() => send({ action: 'edit', ticket: editTicket })}
                  >
                    Открыть документ
                  </button>
                )}
                {modal === 'import' && selection.result.state === 'eligible' && (
                  <button
                    className="primary"
                    onClick={() => {
                      if (selection.result.state === 'eligible')
                        send({ action: 'import', ticket: selection.result.ticket });
                    }}
                  >
                    Импортировать
                  </button>
                )}
                {modal === 'remove' && (
                  <button
                    className="primary remove"
                    onClick={() => send({ action: 'remove', id: selection.item.id })}
                  >
                    Удалить
                  </button>
                )}
              </div>
            </>
          )}
        </Dialog>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
