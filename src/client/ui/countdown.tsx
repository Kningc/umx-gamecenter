import { useEffect, useState } from 'react'

const secondsLeft = (until: number, now: number) => Math.max(0, Math.ceil((until - now) / 1000))

/** 按服务器时间倒数，只显示整秒 */
export function Countdown({ until, now }: { until: number; now: () => number }) {
  const [seconds, setSeconds] = useState(() => secondsLeft(until, now()))
  useEffect(() => {
    const tick = () => setSeconds(secondsLeft(until, now()))
    tick()
    const timer = setInterval(tick, 250)
    return () => clearInterval(timer)
  }, [until, now])
  return <span>{seconds} 秒</span>
}
