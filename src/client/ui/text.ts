const TEXT: Record<string, string> = {
  not_allowed: '你的账号没有建房权限',
  too_many_rooms: '你开的房间已达上限，请先关闭一个',
  daily_limit: '今天新建的房间已达上限，明天再来吧',
  maintenance: '游戏中心正在维护，稍后再来',
  not_found: '链接无效，请向朋友要一个新的',
  room_gone: '房间已经关闭，请向朋友要一个新链接',
  room_closed: '房间已经关闭',
  room_full: '房间连接数已满',
  room_locked: '房主锁定了房间，暂时进不去',
  kicked: '你已被移出这个房间',
  left: '你已离开房间',
  client_outdated: '页面版本过旧，请刷新',
  need_players: '人数不够，还不能开始',
  not_ready: '还有人没准备好或不在线',
  no_seat: '座位已满',
  rate_limited: '操作太快了，慢一点',
  match_gone: '这一局已经结束',
  offline: '网络连接失败，请重试',
}

export const errorText = (code: string) => TEXT[code] ?? `操作没有成功（${code}）`
