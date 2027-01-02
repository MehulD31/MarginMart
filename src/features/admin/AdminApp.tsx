import { useState, type ReactElement } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { UserSearch, BarChart3, Bot, BookOpen, FileUp, Landmark, ScanLine, Boxes, Building2, Calculator, Coins, FileText, Gift, PhoneCall, Radio, ShoppingCart, ClipboardCheck, ClipboardList, Ellipsis, History, Inbox, LayoutDashboard, Navigation, LogOut, Package, Printer, Receipt, Route as RouteIcon, Store, Tags, TrendingUp, Truck, Users, Wallet, type LucideIcon } from 'lucide-react'
import { useAuth } from '../../shared/api/auth'
import { useFitTables } from '../../shared/ui/useFitTables'
import { useStockWatch } from '../../shared/api/db'
import { useMoneyHoldings } from './money'
import { supabase } from '../../shared/api/supabase'
import { LanguageToggle } from '../../shared/ui/LanguageToggle'
import { Brand, Sheet } from '../../shared/ui/kit'
import { initials } from '../../shared/ui/util'
import UsersPage from './UsersPage'
import JoinRequestsPage from './JoinRequestsPage'
import ShopsPage from './ShopsPage'
import CatalogPage from './CatalogPage'
import PriceListsPage from './PriceListsPage'
import NetworkPage from './NetworkPage'
import DashboardPage from './DashboardPage'
import OrdersPage from './OrdersPage'
import TripsPage from './TripsPage'
import KhataPage from './KhataPage'
import ClosingPage, { needsAttention, useClosings } from './ClosingPage'
import AuditPage from './AuditPage'
import InventoryPage from './InventoryPage'
import PurchasesPage from './PurchasesPage'
import PricingPage from './PricingPage'
import SchemesPage from './SchemesPage'
import LivePage from './LivePage'
import CounterSalesPage from './CounterSalesPage'
import MoneyPage from './MoneyPage'
import ChequesPage from './ChequesPage'
import BankPage from './BankPage'
import ScanPage from './ScanPage'
import ParchiPrintPage from './ParchiPrintPage'
import GstBillsPage from './GstBillsPage'
import { tabOf } from './cheque'
import { useCheques } from './chequeData'
import KharchaPage from './KharchaPage'
import ProductsPage from './ProductsPage'
import PepsiPage from './PepsiPage'
import AssistantPage from './AssistantPage'
import SalesReportPage from './SalesReportPage'
import BuyingPage from './BuyingPage'
import FleetPage from './FleetPage'
import CallSheetPage from './CallSheetPage'
import NotBuyingPage from './NotBuyingPage'
import AttendancePage from './AttendancePage'

interface Item { to: string; label: string; icon: LucideIcon; badge?: number }

const usePendingJoins = () => useQuery({
  queryKey: ['join_requests', 'count'],
  queryFn: async () => {
    const { count } = await supabase.from('join_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending')
    return count ?? 0
  },
  refetchInterval: 60_000,
})

export default function AdminApp() {
  useFitTables()
  const { t } = useTranslation()
  const { profile, signOut } = useAuth()
  const { pathname } = useLocation()
  const [moreOpen, setMoreOpen] = useState(false)
  const joins = usePendingJoins().data ?? 0
  // Closed days whose cash is not yet confirmed, or that came back with differences.
  const attention = (useClosings().data ?? []).filter((p) => p.status === 'closed' && needsAttention(p)).length

  const lowStock = (useStockWatch().data ?? []).filter((x) => x.low).length
  // Personal accounts holding company money for more than 7 days.
  const moneyLate = (useMoneyHoldings().data ?? []).filter((h) => h.kind === 'personal' && h.holding_paise > 0 && (h.oldest_days ?? 0) > 7).length
  // cheques to bank today or already past their date (owner, 14 Dec 2026)
  const chequesDue = (useCheques(true).data ?? []).filter((c) => tabOf(c) === 'due').length
  const ops: Item[] = [
    { to: 'dashboard', label: t('nav.dashboard'), icon: LayoutDashboard },
    ...(profile?.role === 'admin' || profile?.role === 'manager' ? [{ to: 'ask', label: t('nav.ask'), icon: Bot }] : []),
    { to: 'orders', label: t('nav.orders'), icon: ClipboardList },
    // admin only, first under "More" on the phone (owner, 2 Dec 2026: "a clear tab for my buy rate and average selling rate")
    ...(profile?.role === 'admin' ? [{ to: 'products', label: t('nav.products'), icon: BarChart3 }] : []),
    { to: 'call-sheet', label: t('nav.callSheet'), icon: PhoneCall },
    { to: 'not-buying', label: t('nav.notBuying'), icon: UserSearch },
    { to: 'attendance', label: t('nav.attendance'), icon: ClipboardCheck },
    { to: 'loading', label: t('nav.loading'), icon: Truck },
    { to: 'fleet', label: t('nav.fleet'), icon: Navigation },
    { to: 'live', label: t('nav.live'), icon: Radio },
    { to: 'sales', label: t('nav.sales'), icon: Receipt },
    { to: 'gst-bills', label: t('nav.gstBills'), icon: FileText },
    { to: 'scan', label: t('nav.scan'), icon: ScanLine },
    { to: 'parchi-print', label: t('nav.parchiPrint'), icon: Printer },
    { to: 'khata', label: t('nav.khata'), icon: BookOpen },
    { to: 'cheques', label: t('nav.cheques'), icon: Landmark, badge: chequesDue },
    ...(profile?.role === 'admin' ? [{ to: 'bank', label: t('nav.bank'), icon: FileUp }] : []),
    { to: 'buying', label: t('nav.buying'), icon: TrendingUp },
    ...(profile?.role === 'admin' || profile?.role === 'manager' ? [{ to: 'money', label: t('nav.money'), icon: Wallet, badge: moneyLate }] : []),
    ...(profile?.role === 'admin' ? [{ to: 'kharcha', label: t('nav.kharcha'), icon: Coins }] : []),
    ...(profile?.role === 'admin' ? [{ to: 'report', label: t('nav.salesReport'), icon: FileText }] : []),
    { to: 'closing', label: t('nav.closing'), icon: ClipboardCheck, badge: attention },
  ]
  // Manager (owner, 13 Nov 2026): runs the day, never sees buy prices, purchases, pricing, logins or the change history.
  const isAdmin = profile?.role === 'admin'
  const setup: Item[] = [
    { to: 'inventory', label: t('nav.inventory'), icon: Boxes, badge: lowStock },
    ...(isAdmin ? [{ to: 'purchases', label: t('nav.purchases'), icon: ShoppingCart }, { to: 'pricing', label: t('nav.pricing'), icon: Calculator },
      { to: 'pepsi', label: t('nav.pepsi'), icon: Building2 }] : []),
    { to: 'schemes', label: t('nav.schemes'), icon: Gift },
    { to: 'shops', label: t('nav.shops'), icon: Store },
    { to: 'catalog', label: t('nav.catalog'), icon: Package },
    ...(isAdmin ? [{ to: 'prices', label: t('nav.prices'), icon: Tags }] : []),
    { to: 'network', label: t('nav.network'), icon: RouteIcon },
  ]
  const people: Item[] = [
    { to: 'join-requests', label: t('nav.joinRequests'), icon: Inbox, badge: joins },
    ...(isAdmin ? [{ to: 'users', label: t('nav.users'), icon: Users }, { to: 'audit', label: t('nav.audit'), icon: History }] : []),
  ]
  const adminOnly = (el: ReactElement) => (isAdmin ? el : <Navigate to="/admin/dashboard" replace />)
  // Bottom bar holds the four most used destinations; the rest live under "More".
  const bottom = ops.slice(0, 3)
  const more = [...ops.slice(3), ...setup, ...people]
  const moreActive = more.some((i) => pathname.includes(`/admin/${i.to}`))

  const link = (i: Item) => (
    <NavLink key={i.to} to={`/admin/${i.to}`} onClick={() => setMoreOpen(false)}>
      <i.icon size={20} aria-hidden="true" /><span>{i.label}</span>
      {!!i.badge && <span className="count" aria-label={t('nav.pendingCount', { n: i.badge })}>{i.badge}</span>}
    </NavLink>
  )

  return (
    <div className="shell">
      <aside className="sidebar on-dark">
        <Brand />
        <nav aria-label={t('nav.admin')}>
          <span className="nav-label">{t('nav.daily')}</span>
          {ops.map(link)}
          <span className="nav-label">{t('nav.setup')}</span>
          {setup.map(link)}
          <span className="nav-label">{t('nav.people')}</span>
          {people.map(link)}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">{initials(profile?.name ?? '')}</span>
            <span className="who"><strong>{profile?.name}</strong><span>{profile && t(`roles.${profile.role}`)}</span></span>
          </div>
          <LanguageToggle className="" />
          <button type="button" onClick={() => void signOut()}><LogOut size={18} aria-hidden="true" />{t('nav.logout')}</button>
        </div>
      </aside>

      <header className="mobile-header">
        <Brand size={16} />
        <LanguageToggle />
      </header>

      <main className="content" id="main">
        <Routes>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="ask" element={<AssistantPage />} />
        <Route path="orders" element={<OrdersPage />} />
          <Route path="call-sheet" element={<CallSheetPage />} />
          <Route path="not-buying" element={<NotBuyingPage />} />
          <Route path="attendance" element={<AttendancePage />} />
          <Route path="loading" element={<TripsPage />} />
      <Route path="fleet" element={<FleetPage />} />
          <Route path="live" element={<LivePage />} />
          <Route path="sales" element={<CounterSalesPage />} />
          <Route path="khata" element={<KhataPage />} />
        <Route path="cheques" element={<ChequesPage />} />
          <Route path="bank" element={adminOnly(<BankPage />)} />
          <Route path="scan" element={<ScanPage />} />
          <Route path="parchi-print" element={<ParchiPrintPage />} />
        <Route path="gst-bills" element={<GstBillsPage />} />
      <Route path="buying" element={<BuyingPage />} />
          <Route path="money" element={<MoneyPage />} />
          <Route path="kharcha" element={adminOnly(<KharchaPage />)} />
          <Route path="products" element={adminOnly(<ProductsPage />)} />
          <Route path="closing" element={<ClosingPage />} />
          <Route path="audit" element={adminOnly(<AuditPage />)} />
          <Route path="inventory" element={<InventoryPage />} />
          <Route path="purchases" element={adminOnly(<PurchasesPage />)} />
          <Route path="pricing" element={adminOnly(<PricingPage />)} />
          <Route path="pepsi" element={adminOnly(<PepsiPage />)} />
          <Route path="report" element={adminOnly(<SalesReportPage />)} />
          <Route path="schemes" element={<SchemesPage />} />
          <Route path="shops" element={<ShopsPage />} />
          <Route path="catalog" element={<CatalogPage />} />
          <Route path="prices" element={adminOnly(<PriceListsPage />)} />
          <Route path="network" element={<NetworkPage />} />
          <Route path="users" element={adminOnly(<UsersPage />)} />
          <Route path="join-requests" element={<JoinRequestsPage />} />
        </Routes>
      </main>

      <nav className="bottom-nav" aria-label={t('nav.admin')}>
        {bottom.map(link)}
        <button type="button" className={moreActive ? 'active' : ''} aria-haspopup="dialog" onClick={() => setMoreOpen(true)}>
          <Ellipsis size={20} aria-hidden="true" /><span>{t('nav.more')}</span>
          {joins > 0 && <span className="count">{joins}</span>}
        </button>
      </nav>

      <Sheet open={moreOpen} title={t('nav.more')} onClose={() => setMoreOpen(false)}>
        <div className="stack-lg">
          <div className="row">
            <span className="avatar-sm" aria-hidden="true">{initials(profile?.name ?? '')}</span>
            <div><strong>{profile?.name}</strong><div className="muted">{profile && t(`roles.${profile.role}`)} · {profile?.phone}</div></div>
          </div>
          <nav className="more-list" aria-label={t('nav.more')}>{more.map(link)}</nav>
          <button type="button" className="danger" onClick={() => void signOut()}><LogOut size={18} aria-hidden="true" />{t('nav.logout')}</button>
        </div>
      </Sheet>
    </div>
  )
}
