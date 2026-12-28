import { describe, expect, it } from 'vitest'
import { captionPrompt, fallbackCaption, finishCaption, mediaOf, PHONE, postIdOf, previewButtons, TAGS, tooBig, waShare, wantsRate, rateDm, GROUP, dmReply, needsAutoReply, hookItems } from './media.mjs'

const ID = '11111111-2222-3333-4444-555555555555'

describe('mediaOf', () => {
  it('takes any video, with its note', () => {
    expect(mediaOf({ video: { file_id: 'V', file_size: 9e6 }, caption: 'godown me naya stock' })).toEqual({ type: 'video', file_id: 'V', size: 9e6, note: 'godown me naya stock' })
    expect(mediaOf({ document: { file_id: 'D', mime_type: 'video/mp4' } }).type).toBe('video')
  })
  it('takes a photo with no caption or one that says post', () => {
    expect(mediaOf({ photo: [{ file_id: 'small' }, { file_id: 'big', file_size: 200000 }] })).toMatchObject({ type: 'image', file_id: 'big', note: '' })
    expect(mediaOf({ photo: [{ file_id: 'p' }], caption: 'insta pe daalo, truck loading' }).note).toBe('insta pe daalo, truck loading')
  })
  it('leaves other photos (e.g. a forwarded Pepsi scheme) alone', () => {
    expect(mediaOf({ photo: [{ file_id: 'p' }], caption: '400ml pe 80 TS 4 din' })).toBeNull()
    expect(mediaOf({ text: 'hello' })).toBeNull()
    expect(mediaOf({ voice: { file_id: 'a' } })).toBeNull()
  })
  it('knows the 20 MB bot limit', () => {
    expect(tooBig({ size: 25 * 1024 * 1024 })).toBe(true)
    expect(tooBig({ size: 5e6 })).toBe(false)
  })
})

describe('captions', () => {
  it('prompt keeps to the business facts', () => {
    const p = captionPrompt('naya Aquafina stock', 'video')
    expect(p).toContain('MarginMart (by K.D. Foods)')
    expect(p).toContain('Never call it a PepsiCo distributor')
    expect(p).toContain('naya Aquafina stock')
    expect(p).not.toMatch(/cold drinks only/i)
  })
  it('always ends with the phone and our tags, no markdown or stray hashtags', () => {
    const c = finishCaption('**Maal aa gaya** #random\nSupela, Bhilai')
    expect(c).toContain(`📞 Call/WhatsApp ${PHONE}`)
    expect(c.endsWith(TAGS)).toBe(true)
    expect(c).not.toContain('**')
    expect(c).not.toContain('#random')
  })
  it('fallback works without AI', () => {
    expect(fallbackCaption('truck loading', 'video')).toContain('truck loading')
    expect(fallbackCaption('', 'image')).toContain(PHONE)
  })
})

describe('preview buttons', () => {
  it('carry the post id, and a reply finds it again', () => {
    const kb = previewButtons(ID)
    expect(kb.inline_keyboard.flat().map((b) => b.callback_data)).toEqual([`sp:ok:${ID}`, `sp:now:${ID}`, `sp:no:${ID}`])
    expect(postIdOf({ reply_markup: kb })).toBe(ID)
    expect(postIdOf({ text: 'x' })).toBeNull()
  })
})

describe('waShare', () => {
  it('puts caption and post link in a wa.me forward link', () => {
    expect(waShare('Naya Sting', 'https://ig/p/1')).toBe('https://wa.me/?text=' + encodeURIComponent('Naya Sting\n\nhttps://ig/p/1'))
  })
  it('works without a link', () => {
    expect(waShare('Hi', null)).toBe('https://wa.me/?text=Hi')
  })
})

describe('rate comments', () => {
  it('spots rate requests in Hinglish, Hindi and typos', () => {
    for (const t of ['RATE', 'rate list bhejo', 'Rate?', 'kitne ka hai', 'bhav kya hai', 'रेट', 'price please', 'ret']) expect(wantsRate(t)).toBe(true)
  })
  it('ignores other comments', () => {
    for (const t of ['nice', 'gaadi mast hai 🔥', 'congratulations', 'separate', '']) expect(wantsRate(t)).toBe(false)
  })
  it('DM has the group link and WhatsApp number, and no prices', () => {
    const d = rateDm('Ramesh Kumar')
    expect(d).toContain('Ramesh ji'); expect(d).toContain(GROUP); expect(d).toContain('wa.me/919630012636')
    expect(d).not.toMatch(/₹\s*\d/)
  })
})
describe('DM auto-reply', () => {
  const P = ['page']
  const m = (from, h) => ({ from: { id: from }, created_time: new Date(Date.now() - h * 3600e3).toISOString() })
  it('replies when the customer wrote last and the Page has not answered', () => {
    expect(needsAutoReply([m('u', 0.1)], P)).toBe(true)
  })
  it('stays quiet when the Page wrote last or answered in the last 24 h', () => {
    expect(needsAutoReply([m('page', 0.1), m('u', 1)], P)).toBe(false)
    expect(needsAutoReply([m('u', 0.1), m('page', 2)], P)).toBe(false)
    expect(needsAutoReply([m('u', 0.1), m('page', 30)], P)).toBe(true)
  })
  it('rate question gets the rate message, anything else a greeting asking shop and area', () => {
    expect(dmReply('Ravi', 'rate batao')).toContain(GROUP)
    expect(dmReply('Ravi Kumar', 'hello')).toContain('Ravi ji')
    expect(dmReply('', 'hello')).toContain('Dukaan ka naam')
  })
})
describe('hookItems (Meta webhook -> what KD answers)', () => {
  const PAGE = '1428432177022562', IG = '17841449663127112'
  it('reads a new Instagram comment and a Facebook top-level comment, never our own or a reply in a thread', () => {
    const ig = { object: 'instagram', entry: [{ id: IG, changes: [
      { field: 'comments', value: { id: 'c1', text: 'RATE', from: { id: '9', username: 'shop_raipur' }, media: { id: 'm1' } } },
      { field: 'comments', value: { id: 'c2', text: 'thanks', parent_id: 'c1', from: { id: '9' } } },
      { field: 'comments', value: { id: 'c3', text: 'RATE', from: { id: IG } } }] }] }
    expect(hookItems(ig, PAGE, IG).comments).toEqual([
      { net: 'ig', id: 'c1', text: 'RATE', who: 'shop_raipur', mine: false }, { net: 'ig', id: 'c3', text: 'RATE', who: undefined, mine: true }])
    const fb = { object: 'page', entry: [{ id: PAGE, changes: [
      { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'p_1', post_id: 'p', parent_id: 'p', message: 'rate?', from: { id: '5', name: 'Ramesh' } } },
      { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'p_2', post_id: 'p', parent_id: 'p_1', message: 'RATE', from: { id: '5' } } },
      { field: 'feed', value: { item: 'reaction', verb: 'add', post_id: 'p' } }] }] }
    expect(hookItems(fb, PAGE, IG).comments).toEqual([{ net: 'fb', id: 'p_1', text: 'rate?', who: 'Ramesh', mine: false }])
  })
  it('reads who sent a DM, once per person, and skips echoes of our own messages', () => {
    const ev = { object: 'page', entry: [{ id: PAGE, messaging: [
      { sender: { id: '77' }, recipient: { id: PAGE }, message: { mid: 'a', text: 'hi' } },
      { sender: { id: '77' }, recipient: { id: PAGE }, message: { mid: 'b', text: 'rate' } },
      { sender: { id: PAGE }, recipient: { id: '77' }, message: { mid: 'c', text: 'Namaste', is_echo: true } },
      { sender: { id: '88' }, recipient: { id: PAGE }, read: { watermark: 1 } }] }] }
    expect(hookItems(ev, PAGE, IG).chats).toEqual([{ platform: 'messenger', user: '77' }])
    expect(hookItems({ object: 'instagram', entry: [{ id: IG, messaging: [{ sender: { id: '66' }, message: { mid: 'x', text: 'RATE' } }] }] }, PAGE, IG).chats)
      .toEqual([{ platform: 'instagram', user: '66' }])
    expect(hookItems({}, PAGE, IG)).toEqual({ comments: [], chats: [] })
  })
})
