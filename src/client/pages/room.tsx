import { type FormEvent, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { boards } from '../../games/boards.ts'
import { catalog } from '../../games/catalog.ts'
import type { Me } from '../../protocol/http.ts'
import { MAX_NICKNAME, type RoomCommand, type RoomView } from '../../protocol/messages.ts'
import { api, errorCode } from '../net/http.ts'
import { RoomConnection } from '../net/room-connection.ts'
import { navigate } from '../router.ts'
import { errorText } from '../ui/text.ts'
import { MatchRules, RoomOptions } from './room-options.tsx'
import { Stage } from './stage.tsx'

const NICKNAME_KEY = 'nickname'

export function RoomPage({ roomId }: { roomId: string }) {
  const [saved] = useState(() => localStorage.getItem(NICKNAME_KEY))
  const [suggested, setSuggested] = useState<string | null>(saved)
  const [connection, setConnection] = useState<RoomConnection | null>(null)
  const [error, setError] = useState<string | null>(null)

  const started = useRef(false)

  const enter = async (nickname: string) => {
    setError(null)
    try {
      await api(`/rooms/${roomId}/join`, 'POST')
      localStorage.setItem(NICKNAME_KEY, nickname)
      setConnection(new RoomConnection(roomId, nickname))
    } catch (e) {
      setError(errorCode(e))
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开页面时自动进房一次
  useEffect(() => {
    // 开发模式下 effect 会跑两遍，只进一次房
    if (started.current) return
    started.current = true
    // 来过的人直接进；第一次来先问昵称，登录用户预填名字
    if (saved) void enter(saved)
    else
      api<Me>('/me').then(
        (me) => setSuggested(me.name),
        () => setSuggested(''),
      )
  }, [])

  useEffect(() => {
    connection?.start()
    return () => connection?.stop()
  }, [connection])

  if (error === 'not_found') return <Closed code={error} />
  if (connection) return <Room connection={connection} />
  if (saved && !error) return <main className="page muted">正在进入房间…</main>
  if (suggested === null) return <main className="page muted">加载中…</main>
  return <NicknameForm initial={suggested} error={error} onSubmit={enter} />
}

function NicknameForm({
  initial,
  error,
  onSubmit,
}: {
  initial: string
  error: string | null
  onSubmit: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    await onSubmit(name.trim())
    setBusy(false)
  }
  return (
    <main className="page">
      <h1>进房前，先取个昵称</h1>
      <form className="card" onSubmit={submit}>
        <label htmlFor="nickname">你的昵称</label>
        <input
          id="nickname"
          value={name}
          maxLength={MAX_NICKNAME}
          autoComplete="nickname"
          onChange={(e) => setName(e.target.value)}
        />
        {error && (
          <p className="notice" role="alert">
            {errorText(error)}
          </p>
        )}
        <button type="submit" className="primary big" disabled={busy || !name.trim()}>
          进入房间
        </button>
      </form>
    </main>
  )
}

function Closed({ code }: { code: string }) {
  return (
    <main className="page">
      <section className="card">
        <p>{errorText(code)}</p>
        {code === 'client_outdated' ? (
          <button type="button" className="primary" onClick={() => location.reload()}>
            刷新页面
          </button>
        ) : (
          <button type="button" onClick={() => navigate('/')}>
            回到首页
          </button>
        )}
      </section>
    </main>
  )
}

function Room({ connection }: { connection: RoomConnection }) {
  const state = useSyncExternalStore(connection.subscribe, connection.getState)
  const { room, game } = state
  const [shownError, setShownError] = useState<string | null>(null)
  const gameId = room?.gameId ?? ''

  useEffect(() => {
    if (!state.error) return
    const { code } = state.error
    setShownError(catalog[gameId]?.errors?.[code] ?? errorText(code))
    const timer = setTimeout(() => setShownError(null), 4000)
    return () => clearTimeout(timer)
  }, [state.error, gameId])

  if (state.fatal) return <Closed code={state.fatal} />
  if (!room) return <main className="page muted">正在进入房间…</main>

  const send = (command: RoomCommand) => connection.send(command)
  const isHost = room.hostId === room.you.memberId
  const Board = boards[room.gameId]
  const meta = catalog[room.gameId]

  const header = (
    <header className="row">
      <h1>{meta?.name}</h1>
      <InviteButton />
      <ConfirmButton
        label="离开"
        ask={room.phase === 'playing' && room.you.matchSeat !== null ? '确定离开？会判负' : '确定离开？'}
        onConfirm={() => send({ t: 'room.leave' })}
      />
    </header>
  )
  // 悬浮显示：挤动页面会让人点错牌
  const toasts = (
    <div className="toasts">
      {state.status !== 'open' ? (
        <p className="notice" role="status">
          连接断开，正在重连…
        </p>
      ) : (
        state.slow && (
          <p className="notice" role="status">
            网络有点慢，正在确认你的操作…
          </p>
        )
      )}
      {shownError && (
        <p className="notice" role="alert">
          {shownError}
        </p>
      )}
    </div>
  )
  const board = game && Board && room.match && (
    <Suspense fallback={<p className="muted">正在加载牌桌…</p>}>
      <Board
        key={game.matchId}
        view={game.view}
        events={game.events}
        seats={room.match.seats}
        mySeat={room.you.matchSeat}
        pending={state.pending || state.status !== 'open' || room.phase !== 'playing'}
        serverNow={connection.serverNow}
        act={(action: unknown) => connection.act(action)}
      />
    </Suspense>
  )
  const rules = meta && <MatchRules meta={meta} options={room.options} />
  const watching = room.you.matchSeat === null && '你在观战，这局结束后可以入座。'
  const members = (
    <>
      <Members room={room} isHost={isHost} send={send} />
      {isHost && <HostSettings room={room} send={send} />}
    </>
  )

  if (room.phase !== 'waiting' && meta?.layout === 'landscape')
    return (
      <Stage
        menu={
          <>
            {header}
            {watching && <p className="muted">{watching}</p>}
            {rules}
            {members}
          </>
        }
        toasts={toasts}
        dialog={room.phase === 'finished' && <ResultPanel room={room} isHost={isHost} send={send} />}
      >
        {board}
      </Stage>
    )

  return (
    <main className="page">
      {header}
      {toasts}
      {room.notice === 'match_voided' && <p className="notice">游戏更新了，上一局已作废，重新开一局吧。</p>}

      {room.phase === 'waiting' ? (
        <WaitingRoom room={room} isHost={isHost} send={send} />
      ) : (
        <>
          {room.phase === 'finished' && <ResultPanel room={room} isHost={isHost} send={send} />}
          {board}
          {rules}
          {watching && <p className="muted">{watching}</p>}
        </>
      )}

      {members}
    </main>
  )
}

function HostSettings({ room, send }: Omit<PanelProps, 'isHost'>) {
  return (
    <section className="card">
      <label className="check">
        <input
          type="checkbox"
          checked={room.locked}
          onChange={(e) => send({ t: 'room.lock', locked: e.target.checked })}
        />
        锁定房间，新人不能进来
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={room.listed}
          onChange={(e) => send({ t: 'room.configure', listed: e.target.checked })}
        />
        在大厅显示，名单里的朋友都能看到
      </label>
    </section>
  )
}

type PanelProps = { room: RoomView; isHost: boolean; send: (command: RoomCommand) => void }

function WaitingRoom({ room, isHost, send }: PanelProps) {
  const me = room.members.find((m) => m.id === room.you.memberId)
  const games = Object.values(catalog)
  const meta = catalog[room.gameId]
  return (
    <section className="card">
      {isHost && games.length > 1 && (
        <label className="field">
          游戏
          <select value={room.gameId} onChange={(e) => send({ t: 'room.configure', gameId: e.target.value })}>
            {games.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {meta && <RoomOptions meta={meta} options={room.options} isHost={isHost} send={send} />}
      <div className="row">
        {me?.seat == null ? (
          <button type="button" className="primary grow big" onClick={() => send({ t: 'room.sit' })}>
            入座
          </button>
        ) : (
          <>
            <button type="button" onClick={() => send({ t: 'room.stand' })}>
              观战
            </button>
            {isHost ? (
              <button type="button" className="primary grow big" onClick={() => send({ t: 'room.start' })}>
                开始
              </button>
            ) : (
              <button
                type="button"
                className={me.ready ? 'grow big' : 'primary grow big'}
                onClick={() => send({ t: 'room.ready', ready: !me.ready })}
              >
                {me.ready ? '取消准备' : '准备'}
              </button>
            )}
          </>
        )}
        {isHost && me?.seat == null && (
          <button type="button" onClick={() => send({ t: 'room.start' })}>
            开始
          </button>
        )}
      </div>
    </section>
  )
}

function ResultPanel({ room, isHost, send }: PanelProps) {
  const winners = room.match?.result?.winners ?? []
  const names = winners.map((seat) => room.match?.seats[seat]?.nickname).join('、')
  const mine = room.you.matchSeat
  const title =
    winners.length === 0 ? '这局没有赢家' : mine !== null && winners.includes(mine) ? '你赢了！' : `${names} 赢了`
  return (
    <section className="card result" role="status">
      <strong>{title}</strong>
      <Ranking room={room} />
      {isHost ? (
        <button type="button" className="primary big" onClick={() => send({ t: 'room.again' })}>
          再来一局 / 换游戏
        </button>
      ) : (
        <span className="muted">等房主开下一局</span>
      )}
    </section>
  )
}

/** 完整名次，只有给出名次的游戏才有 */
function Ranking({ room }: { room: RoomView }) {
  const { ranking } = room.match?.result ?? {}
  if (!ranking || ranking.length < 2) return null
  let place = 1
  return (
    <ul className="ranking">
      {ranking.map((seats) => {
        const text = `第 ${place} 名：${seats.map((seat) => room.match?.seats[seat]?.nickname).join('、')}`
        // 并列的人占掉后面的名次
        place += seats.length
        return <li key={seats[0]}>{text}</li>
      })}
    </ul>
  )
}

function Members({ room, isHost, send }: PanelProps) {
  return (
    <section>
      <h2>房间里的人</h2>
      <ul className="list">
        {room.members.map((m) => (
          <li key={m.id} className={`card row${m.online ? '' : ' offline'}`}>
            <div className="grow name">
              {m.nickname}
              {m.id === room.you.memberId && '（你）'}
            </div>
            <span className="muted">
              {[
                m.id === room.hostId && '房主',
                !m.online && '离线',
                room.phase === 'waiting' &&
                  (m.seat === null ? '观战' : m.id === room.hostId ? null : m.ready ? '已准备' : '未准备'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {isHost && m.id !== room.you.memberId && (
              <ConfirmButton
                label="移出"
                ask="移出后不能再进来，确定？"
                onConfirm={() => send({ t: 'room.kick', memberId: m.id })}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** 点两次才执行。不用浏览器的确认框：横屏时画面可能是转过来的，确认框不会跟着转 */
function ConfirmButton({ label, ask, onConfirm }: { label: string; ask: string; onConfirm: () => void }) {
  const [askedAt, setAskedAt] = useState<number | null>(null)
  useEffect(() => {
    if (askedAt === null) return
    const timer = setTimeout(() => setAskedAt(null), 4000)
    return () => clearTimeout(timer)
  }, [askedAt])
  const click = () => {
    if (askedAt === null) return setAskedAt(performance.now())
    // 连点两下多半是手快，不算确认
    if (performance.now() - askedAt > 500) onConfirm()
  }
  return (
    <button type="button" className={askedAt === null ? 'quiet' : 'primary'} onClick={click}>
      {askedAt === null ? label : ask}
    </button>
  )
}

function InviteButton() {
  const [copied, setCopied] = useState(false)
  const invite = async () => {
    const url = location.href
    try {
      // 手机上优先调起系统分享
      if (navigator.share && matchMedia('(pointer: coarse)').matches)
        return await navigator.share({ title: '一起玩游戏', url })
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) prompt('复制这个链接发给朋友', url)
    }
  }
  return (
    <button type="button" onClick={invite}>
      {copied ? '已复制链接' : '邀请朋友'}
    </button>
  )
}
