import { useCallback, useEffect, useState } from 'react'
import { catalog } from '../../games/catalog.ts'
import type { Me, RoomSummary } from '../../protocol/http.ts'
import { api, errorCode } from '../net/http.ts'
import { navigate } from '../router.ts'
import { errorText } from '../ui/text.ts'

const PHASE = { waiting: '等待中', playing: '对局中', finished: '已结束' }
const LOGIN_ERROR: Record<string, string> = {
  failed: '登录没有成功，请再试一次',
  not_configured: '还没有配置 GitHub 登录',
}

export function LobbyPage() {
  const [me, setMe] = useState<Me | null>(null)
  const [rooms, setRooms] = useState<RoomSummary[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(
    () => LOGIN_ERROR[new URLSearchParams(location.search).get('login') ?? ''] ?? null,
  )

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (e) {
      setError(errorText(errorCode(e)))
    } finally {
      setBusy(false)
    }
  }, [])

  const refresh = useCallback(
    () =>
      run(async () => {
        const me = await api<Me>('/me')
        setMe(me)
        setRooms(me.canHost ? (await api<{ rooms: RoomSummary[] }>('/rooms')).rooms : null)
      }),
    [run],
  )

  useEffect(() => {
    if (location.search) history.replaceState(null, '', '/')
    void refresh()
    const onVisible = () => document.visibilityState === 'visible' && void refresh()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  const create = () => run(async () => navigate(`/r/${(await api<{ roomId: string }>('/rooms', 'POST')).roomId}`))
  const close = (roomId: string) =>
    run(async () => {
      await api(`/rooms/${roomId}`, 'DELETE')
      setRooms((list) => list?.filter((r) => r.roomId !== roomId) ?? null)
    })
  const logout = () =>
    run(async () => {
      await api('/auth/logout', 'POST')
      setMe({ signedIn: false, name: '', canHost: false })
      setRooms(null)
    })

  return (
    <main className="page">
      <header className="row">
        <h1>游戏中心</h1>
        {me?.signedIn && (
          <button type="button" className="quiet" disabled={busy} onClick={logout}>
            退出 {me.name}
          </button>
        )}
      </header>

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}

      {me && !me.signedIn && (
        <section className="card">
          <p>有朋友发来的链接？直接打开就能玩，不用登录。</p>
          <p className="muted">想自己开房间，需要登录，并由管理员加入名单。</p>
          <a className="button primary" href="/api/auth/github">
            用 GitHub 登录
          </a>
          {import.meta.env.DEV && (
            <a className="button" href="/api/auth/dev?id=1">
              本地假登录
            </a>
          )}
        </section>
      )}
      {me?.signedIn && !me.canHost && (
        <section className="card">
          <p>你已登录，但还没有开房间的权限。请联系管理员加入名单。</p>
          <p className="muted">朋友发来的房间链接可以直接打开。</p>
        </section>
      )}
      {me?.canHost && (
        <>
          <button type="button" className="primary big" disabled={busy} onClick={create}>
            开个房间
          </button>
          <section>
            <div className="row">
              <h2>房间</h2>
              <button type="button" className="quiet" disabled={busy} onClick={() => void refresh()}>
                刷新
              </button>
            </div>
            {rooms?.length === 0 && <p className="muted">现在没有房间，开一个叫朋友来吧。</p>}
            <ul className="list">
              {rooms?.map((r) => (
                <li key={r.roomId} className="card row">
                  <div className="grow">
                    <strong>{catalog[r.gameId]?.name ?? r.gameId}</strong>
                    <div className="muted">
                      {r.mine ? '你开的' : `${r.ownerName} 开的`} · {r.players} 人在线 · {PHASE[r.phase]}
                      {r.mine && !r.listed && ' · 仅链接可进'}
                    </div>
                  </div>
                  {r.mine && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => confirm('关闭后所有人都会离开，确定吗？') && void close(r.roomId)}
                    >
                      关闭
                    </button>
                  )}
                  <button type="button" className="primary" onClick={() => navigate(`/r/${r.roomId}`)}>
                    进入
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <section>
        <h2>游戏</h2>
        <ul className="list">
          {Object.values(catalog).map((g) => (
            <li key={g.id} className="card">
              <strong>{g.name}</strong>
              <div className="muted">
                {g.tagline} · {g.seats.min === g.seats.max ? g.seats.min : `${g.seats.min}–${g.seats.max}`} 人
              </div>
            </li>
          ))}
        </ul>
      </section>
    </main>
  )
}
