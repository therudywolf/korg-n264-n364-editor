import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  CatalogDetail,
  FaultCode,
  ServiceBridge,
  ServiceCommand,
  ServiceView,
} from '../../shared/sysexdb/service';
import { Art, Icon } from './Art';

declare global {
  interface Window {
    sysexDemo: ServiceBridge;
  }
}

const reasons: Record<FaultCode, string> = {
  disabled: 'Для каталога нужен включённый режим и Client ID.',
  'wrong-device': 'Модель или производитель не совпали с выбранным инструментом.',
  ambiguous: 'Найдено несколько подходящих устройств. Автовыбор отключён.',
  'catalog-changed': 'Карточка изменилась. Выбери файл заново.',
  'invalid-response': 'Не удалось проверить ответ каталога.',
  stale: 'Выбор устарел. Открой карточку заново.',
  busy: 'Предыдущая операция ещё выполняется.',
  unsupported: 'Этот формат, размер или статус файла не поддерживается. Доступна только карточка.',
  analysis: 'В анализе файла обнаружены ошибки или не хватает данных. Доступна только карточка.',
  integrity: 'Размер или SHA-256 не совпадает с карточкой. Файл отклонён целиком.',
  mime: 'Неожиданный тип содержимого. Файл отклонён.',
  'invalid-frame': 'Структура SysEx повреждена. Ни один патч не импортирован.',
  'client-id': 'Идентификатор приложения отклонён. Повторный вход не поможет.',
  'sign-in': 'Для получения файла войди заново.',
  denied: 'Доступ не предоставлен. Каталог остаётся доступным.',
  missing: 'Публичный файл больше не доступен.',
  'rate-limited': 'Исчерпан лимит запросов.',
  unavailable: 'Не удалось завершить операцию. Повтори попытку вручную.',
  redirect: 'Переход на другой адрес запрещён.',
  network: 'Соединение прервано. Проверь доступность источника и повтори вручную.',
  timeout: 'Время ожидания истекло. Повтори попытку вручную.',
  cancelled: 'Вход отменён. Карточка сохранена.',
  expired: 'Срок действия кода, сеанса или предпросмотра истёк.',
  'revoke-failed':
    'Локальный доступ прекращён. Отзыв не подтверждён. Проверь раздел Connected apps в SysexDB.',
};
const warnings = {
  'programs-not-included': 'В банке нет программ, на которые ссылаются комбинации.',
  'shared-model-id': 'ID 35 используется несколькими моделями Korg.',
  'checksum-unverified': 'Контрольная сумма Korg не проверена.',
  'opaque-companion': 'Сопутствующий кадр исключён из просмотра.',
};

function Metadata({ card }: { card: CatalogDetail }) {
  const { credit } = card;
  return (
    <>
      <div className="hero">
        <Art id={card.id} />
        <div>
          <small>
            KORG {card.model} · #{card.id}
          </small>
          <h1>{card.type || 'Банк #' + card.id}</h1>
          <span>
            .{card.fileFormat} · {card.size?.toLocaleString('ru-RU') ?? '—'} байт ·{' '}
            {card.messageCount ?? '—'} сообщ.
          </span>
        </div>
      </div>
      <div className="facts">
        <span>
          Статус <b>{card.status}</b>
        </span>
        <span>
          Дата <b>{card.uploadedOn?.slice(0, 10) ?? '—'}</b>
        </span>
        <span>
          ID модели <b>{card.modelId ?? 'не указан'}</b>
        </span>
        <span>
          Сумма Korg{' '}
          <b>{card.checksum === 'notChecked' ? 'не проверена' : (card.checksum ?? '—')}</b>
        </span>
      </div>
      <div className="credit">
        {credit && <p>{credit.text}</p>}
        <span>Data from SysexDB.com · Синтетический пример</span>
        {card.source && <code>{card.source}</code>}
        {credit?.license === 'CC-BY-SA-4.0' && (
          <span>{credit.author} · CC-BY-SA-4.0 · creativecommons.org/licenses/by-sa/4.0/</span>
        )}
        {credit?.license === 'LicenseRef-SysexDB-Terms' && (
          <span>LicenseRef-SysexDB-Terms · Только с этой карточкой</span>
        )}
        {card.sha256 && (
          <details>
            <summary>SHA-256 из карточки</summary>
            <code>{card.sha256}</code>
          </details>
        )}
      </div>
      {!card.blocked && card.modelId === null && (
        <p className="note">ID не указан. Проверка всех кадров обязательна.</p>
      )}
    </>
  );
}

type Preview = NonNullable<ServiceView['preview']>;
function Patches({ preview }: { preview: Preview }) {
  const [section, setSection] = useState(0);
  const [bank, setBank] = useState(0);
  const selected = preview.sections[section];
  return (
    <section aria-label="Проверенные патчи" className="patches">
      <div className="row">
        {preview.sections.map((s, i) => (
          <button key={s.kind} aria-pressed={section === i} onClick={() => setSection(i)}>
            {s.kind === 'program' ? 'Program' : 'Combi'} {s.count}
          </button>
        ))}
        <span className="spacer" />
        {['A', 'B'].map((name, i) => (
          <button
            key={name}
            aria-label={'Банк ' + name}
            aria-pressed={bank === i}
            onClick={() => setBank(i)}
          >
            {name}
          </button>
        ))}
      </div>
      <ul className="slots">
        {selected.names.slice(100 * bank, 100 * (bank + 1)).map((name, i) => (
          <li key={i}>
            <code>
              {bank ? 'B' : 'A'}
              {String(i).padStart(2, '0')}
            </code>
            {name}
          </li>
        ))}
      </ul>
    </section>
  );
}

const initial: ServiceView = {
  page: null,
  detail: null,
  auth: { state: 'signed-out' },
  preview: null,
  previewExpiresAtMs: null,
  error: null,
  opened: false,
};
function Service() {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState<ServiceCommand['action'] | null>(null);
  const [model, setModel] = useState<'N264' | 'N364'>('N264');
  const [now, setNow] = useState(Date.now);
  const sequence = useRef(0);
  const { auth, detail, page, preview, previewExpiresAtMs, error } = view;
  const until = error?.retryAtMs ?? 0;
  const limited = now < until;
  const locked = busy === 'import';
  const send = useCallback(async (command: ServiceCommand) => {
    const serial = ++sequence.current;
    if (command.action !== 'status') setBusy(command.action);
    if (command.action === 'list') setModel(command.model);
    try {
      const result = await window.sysexDemo.dispatch(command);
      if (serial === sequence.current) setView(result);
    } catch {
      if (serial === sequence.current) setView({ ...initial, error: { code: 'unavailable' } });
    } finally {
      if (serial === sequence.current) {
        setNow(Date.now());
        setBusy(null);
      }
    }
  }, []);
  useEffect(() => {
    void send({ action: 'list', model: 'N264', page: 1 });
  }, [send]);

  // Status reads only the main process snapshot. The renderer never polls the provider.
  useEffect(() => {
    if (busy) return;
    if (auth.state === 'pending') {
      const timer = setTimeout(() => void send({ action: 'status' }), 500);
      return () => clearTimeout(timer);
    }
    if (auth.state === 'connected') {
      const ms = Math.min(auth.expiresAtMs, previewExpiresAtMs ?? Infinity) - Date.now();
      const timer = setTimeout(() => void send({ action: 'status' }), Math.max(1, ms + 1));
      return () => clearTimeout(timer);
    }
  }, [busy, auth, previewExpiresAtMs, send]);
  useEffect(() => {
    if (!limited) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [limited]);

  const pages = page ? Math.ceil(page.totalCount / page.pageSize) : 0;
  const pending = auth.state === 'pending';
  const blocked = !!busy || limited;
  const list = (num: number) => send({ action: 'list', model, page: num });

  return (
    <div className="demo">
      <header>
        <div className="brand">
          <Icon name="layers" size={23} />
          N-Series <span>SysexDB</span>
        </div>
        <div className="offline">Заглушки · без сети и MIDI</div>
        <span className="spacer" />
        {auth.state === 'connected' ? (
          <button disabled={locked || busy === 'logout'} onClick={() => send({ action: 'logout' })}>
            <Icon name="power" />
            Выйти
          </button>
        ) : (
          <span className="muted">{pending ? 'Ожидание кода' : 'Без входа'}</span>
        )}
      </header>
      <div className="workspace">
        <aside>
          <div className="row models" role="group" aria-label="Модель">
            {(['N264', 'N364'] as const).map((item) => (
              <button
                key={item}
                aria-pressed={model === item}
                disabled={locked || limited}
                onClick={() => send({ action: 'list', model: item, page: 1 })}
              >
                Korg {item}
              </button>
            ))}
          </div>
          <div className="caption">
            Публичные файлы <b>{page?.totalCount ?? '—'}</b>
          </div>
          <div className="entries">
            {busy === 'list' ? (
              <p role="status">Загрузка каталога…</p>
            ) : (
              page?.items.map((item) => (
                <button
                  className="entry"
                  key={item.entry}
                  aria-pressed={detail?.entry === item.entry}
                  disabled={locked || limited}
                  onClick={() => send({ action: 'details', entry: item.entry })}
                >
                  <Art small id={item.id} />
                  <span>
                    <strong>{item.type ?? 'Банк #' + item.id}</strong>
                    <small>
                      #{item.id} · .{item.fileFormat}
                    </small>
                  </span>
                  <Icon name="next" />
                </button>
              ))
            )}
            {!busy && page?.totalCount === 0 && (
              <p role="status">У этой модели пока нет публичных файлов.</p>
            )}
          </div>
          <div className="row pagination">
            <button
              aria-label="Предыдущая страница"
              disabled={blocked || !page || page.page === 1}
              onClick={() => list((page?.page ?? 1) - 1)}
            >
              <Icon name="back" />
            </button>
            {pages > 0 ? (
              <span>
                {page?.page} / {pages}
              </span>
            ) : (
              <span>—</span>
            )}
            <button
              aria-label="Следующая страница"
              disabled={blocked || !page || page.page >= pages}
              onClick={() => list((page?.page ?? 1) + 1)}
            >
              <Icon name="next" />
            </button>
          </div>
          <small>Data from SysexDB.com · Демо</small>
        </aside>

        <main>
          {error && (
            <div role="alert" className="problem">
              <Icon name="warn" />
              <span>
                {reasons[error.code]}{' '}
                {limited && 'Повтор через ' + Math.ceil((until - now) / 1000) + ' с.'}
              </span>
              {!page && (
                <button disabled={blocked} onClick={() => list(1)}>
                  Повторить
                </button>
              )}
            </div>
          )}
          {auth.state === 'pending' && (
            <div className="auth" role="status">
              <div>
                <small>
                  ДЕМО-КОД · {Math.max(0, Math.ceil((auth.expiresAtMs - now) / 1000))} с
                </small>
                <strong>{auth.userCode}</strong>
              </div>
              <div className="row">
                <button disabled={!!busy} onClick={() => send({ action: 'cancelAuth' })}>
                  Отменить вход
                </button>
                {auth.submitted ? (
                  <span>Ожидаем ответ…</span>
                ) : (
                  <>
                    <button disabled={!!busy} onClick={() => send({ action: 'deny' })}>
                      Отказать в доступе
                    </button>
                    <button
                      className="primary"
                      disabled={!!busy}
                      onClick={() => send({ action: 'activate' })}
                    >
                      Подтвердить код
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
          {view.opened && (
            <p className="success" role="status">
              Отдельный документ открыт. Основная библиотека не изменилась.
            </p>
          )}
          {busy === 'details' || busy === 'list' ? (
            <p className="note">Проверяем метаданные…</p>
          ) : !detail ? (
            <div className="prompt">
              <Icon name="file" size={38} />
              <h1>{page?.totalCount === 0 ? 'Нет записей для ' + model : 'Выбери файл'}</h1>
              <p>Карточки доступны без входа. Содержимое загружается только по твоей команде.</p>
            </div>
          ) : (
            <>
              <Metadata card={detail} />
              {detail.blocked ? (
                <p className="note">{reasons[detail.blocked]}</p>
              ) : auth.state === 'signed-out' ? (
                <div className="access">
                  <p>
                    В тестовом входе запрашивается только <code>sysex.read</code>. У сервиса это
                    право охватывает и твои приватные файлы. Здесь доступны только вымышленные
                    публичные записи.
                  </p>
                  <button
                    className="primary"
                    disabled={blocked}
                    onClick={() => send({ action: 'startAuth' })}
                  >
                    Тестовый вход
                  </button>
                </div>
              ) : auth.state === 'connected' && !preview ? (
                <div className="access">
                  <p>
                    Файл будет проверен в памяти. Импорт в редактор требует отдельного
                    подтверждения.
                  </p>
                  {busy === 'download' ? (
                    <button onClick={() => send({ action: 'discard' })}>Отменить получение</button>
                  ) : (
                    <button
                      className="primary"
                      disabled={blocked}
                      onClick={() => send({ action: 'download', entry: detail.entry })}
                    >
                      Получить для проверки
                    </button>
                  )}
                </div>
              ) : null}
              {preview && (
                <section>
                  <div className="verified">
                    <span>
                      <Icon name="shield" /> Структура и SHA-256 проверены
                    </span>
                    <div className="row">
                      <button disabled={locked} onClick={() => send({ action: 'discard' })}>
                        Сбросить
                      </button>
                      {preview.state === 'eligible' ? (
                        <button
                          className="primary"
                          disabled={!!busy}
                          onClick={() => send({ action: 'import', ticket: preview.ticket })}
                        >
                          Импортировать отдельно
                        </button>
                      ) : (
                        <b>All-Data · Только просмотр</b>
                      )}
                    </div>
                  </div>
                  <p className="note">
                    {preview.warnings.map((value) => warnings[value]).join(' ')}
                  </p>
                  <Patches key={detail.entry} preview={preview} />
                </section>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Service />);
