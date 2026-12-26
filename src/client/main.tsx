import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { LobbyPage } from './pages/lobby.tsx'
import { RoomPage } from './pages/room.tsx'
import { navigate, usePath } from './router.ts'
import './ui/style.css'

function App() {
  const path = usePath()
  const roomId = /^\/r\/([\w-]+)\/?$/.exec(path)?.[1]
  if (roomId) return <RoomPage key={roomId} roomId={roomId} />
  if (path === '/') return <LobbyPage />
  return (
    <main className="page">
      <h1>没有这个页面</h1>
      <button type="button" onClick={() => navigate('/')}>
        回到首页
      </button>
    </main>
  )
}

const isLocal = location.hostname === 'localhost' || location.hostname.endsWith('.localhost')
if (location.protocol === 'http:' && !isLocal) {
  location.replace(location.href.replace(/^http:/, 'https:'))
} else {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
