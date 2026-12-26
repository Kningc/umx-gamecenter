import { useEffect, useState } from 'react'

/** 按服务器时间倒数，只显示整秒 */
export function Countdown({ until, now }: { until: number; now: () => number }) {
  const left = () => Math.max(0, Math.ceil((until - now()) / 1000))
  const [seconds, setSeconds] = useState(left)
  useEffect(() => {
    setSeconds(left())
    const timer = setInterval(() => setSeconds(left()), 250)
    return () => clearInterval(timer)
  }, [until])
  return <span>{seconds} 秒</span>
}
