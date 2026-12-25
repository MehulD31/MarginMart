import { describe, expect, it } from 'vitest'
import { distance, searchShops, shopRank, skeleton, wordLike } from './shopSearch.js'

const S = (name: string, extra: Record<string, string> = {}) => ({ name, owner_name: null, locality: null, phone: null, ...extra })
const shops = [S('Walfare Bar', { owner_name: 'Chandan Singh', locality: 'Vaishali Nagar', phone: '7000633232' }), S('Rainbow Bar', { owner_name: 'Uma' }), S('Sahu Kirana'), S('Sahu Paan'),
  S('Shahid Provision'), S('Gupta Paan', { phone: '9876543210' }), S('Welcome General Store')]

describe('shop search forgives spelling', () => {
  it('"welfare" finds Walfare Bar (the case from 25 Dec)', () => {
    expect(searchShops(shops, 'welfare').map((s) => s.name)).toEqual(['Walfare Bar'])
    expect(searchShops(shops, 'welfare bar').map((s) => s.name)).toEqual(['Walfare Bar'])
    expect(searchShops(shops, 'wellfare').map((s) => s.name)).toEqual(['Walfare Bar'])
    expect(searchShops(shops, 'welf').map((s) => s.name)).toContain('Walfare Bar')
  })
  it('exact matches still come first, variants only after them', () => {
    const r = searchShops(shops, 'sahu').map((s) => s.name)
    expect(r.slice(0, 2)).toEqual(['Sahu Kirana', 'Sahu Paan'])
    expect(shopRank(shops[0], 'wal')).toBe(0); expect(shopRank(shops[0], 'welfare')).toBe(4)
  })
  it('a number only matches a phone number', () => {
    expect(searchShops(shops, '98765').map((s) => s.name)).toEqual(['Gupta Paan']); expect(searchShops(shops, '12345')).toEqual([])
  })
  it('does not match unrelated shops', () => {
    expect(searchShops(shops, 'xyz')).toEqual([]); expect(shopRank(shops[1], 'welfare')).toBe(-1); expect(shopRank(shops[6], 'welfare')).toBe(-1)
  })
  it('a plain filter keeps the list order and is not flooded when there are many exact matches', () => {
    const many = Array.from({ length: 10 }, (_, i) => S(`Sahu Store ${i}`)).concat(S('Sahi Traders'))
    expect(searchShops(many, 'sahu', { keepOrder: true }).length).toBe(10)
    expect(searchShops(shops, 'welfare', { keepOrder: true }).map((s) => s.name)).toEqual(['Walfare Bar'])
  })
  it('limit and empty search', () => {
    expect(searchShops(shops, '').length).toBe(shops.length); expect(searchShops(shops, 'a', { limit: 2 }).length).toBe(2)
  })
  it('works on Hindi names (exact only) and wrapped records', () => {
    const h = [S('साहू किराना'), S('गुप्ता पान')]
    expect(searchShops(h, 'साहू').map((s) => s.name)).toEqual(['साहू किराना'])
    expect(searchShops([{ shop: S('Walfare Bar') }], 'welfare', { get: (x) => x.shop }).length).toBe(1)
  })
  it('the building blocks', () => {
    expect(['welfare', 'walfare', 'wellfare', 'welfair'].map(skeleton)).toEqual(['wlfr', 'wlfr', 'wlfr', 'wlfr'])
    expect(distance('kitten', 'sitting', 3)).toBe(3); expect(distance('abc', 'abcdefgh', 2)).toBe(3)
    expect(wordLike('kirana', 'kerana')).toBe(true); expect(wordLike('sahu', 'sahi')).toBe(true); expect(wordLike('bar', 'baz')).toBe(false)
  })
})
