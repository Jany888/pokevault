import React from 'react'
import { Link, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import ChecklistHome from '../../src/components/checklists/ChecklistHome'
import ChecklistManager from '../../src/components/checklists/ChecklistManager'
import ChecklistPage from '../../src/components/checklists/ChecklistPage'
import CollectionsOverview from '../../src/components/checklists/CollectionsOverview'
import CataloguePicker from '../../src/components/checklists/CataloguePicker'
import Settings from '../../src/pages/Settings'
import ScanQueue from '../../src/pages/ScanQueue'
import Shops from '../../src/pages/Shops'
import ProxyGeneratorPage from '../../src/pages/ProxyGeneratorPage'
import CardScannerPage from '../../src/pages/CardScannerPage'
import PublicBinderPlannerPage from '../../src/pages/PublicBinderPlannerPage'
import TradeCalculatorPage from '../../src/pages/TradeCalculatorPage'
import BinderLogoGeneratorPage from '../../src/pages/BinderLogoGeneratorPage'
import SavedViews from '../../src/pages/SavedViews'
import ShoppingCart from '../../src/pages/ShoppingCart'
import Pokedex from '../../src/pages/Pokedex'
import Trades from '../../src/pages/Trades'
import { resetDemoData } from './demo-api.mjs'

export function PagePreview({ role, canvasMinHeight = 0 }) {
  const navigate = useNavigate(), location = useLocation()
  const admin = element => role === 'admin' ? element : <div className="ref-empty"><h2>Admin only</h2><p>This page is not visible to guests.</p><Link to="/">Back to Home</Link></div>
  return <div data-reference-page data-demo-route={location.pathname} className="ref-page-preview">
    <div className="ref-page-tools"><span>Interactive demo · {location.pathname}</span><div><button type="button" className="ref-mini-button" onClick={() => navigate(-1)}>← Back</button><button type="button" className="ref-mini-button" onClick={() => navigate('/')}>Home</button><button type="button" className="ref-mini-button" onClick={resetDemoData}>Reset demo data</button></div></div>
    <div className="ref-page-content"><div className="ref-role-page-content" style={{ minHeight: canvasMinHeight || undefined }}><Routes>
      <Route path="/" element={<ChecklistHome />} />
      <Route path="/binders" element={<ChecklistManager kind="binder" />} />
      <Route path="/binders/:binderId" element={<ChecklistPage />} />
      <Route path="/decks" element={admin(<ChecklistManager kind="deck" />)} />
      <Route path="/decks/:deckId" element={admin(<ChecklistPage />)} />
      <Route path="/custom-entries" element={admin(<ChecklistManager kind="custom" />)} />
      <Route path="/settings" element={admin(<Settings />)} />
      <Route path="/scans" element={admin(<ScanQueue />)} />
      <Route path="/scans/:jobId" element={admin(<ScanQueue />)} />
      <Route path="/collection" element={<CollectionsOverview />} />
      <Route path="/collection/:setId" element={<ChecklistPage />} />
      <Route path="/search" element={<CataloguePicker embedded />} />
      <Route path="/graded" element={<ChecklistManager kind="graded" />} />
      <Route path="/shops" element={<Shops />} />
      <Route path="/shops/:shopId" element={<Shops />} />
      <Route path="/proxies" element={<ProxyGeneratorPage />} />
      <Route path="/scanner" element={<CardScannerPage />} />
      <Route path="/binder-planner" element={<PublicBinderPlannerPage />} />
      <Route path="/trade-calculator" element={<TradeCalculatorPage />} />
      <Route path="/logo-generator" element={<BinderLogoGeneratorPage />} />
      <Route path="/views" element={<SavedViews />} />
      <Route path="/views/:viewId" element={<SavedViews />} />
      <Route path="/cart" element={<ShoppingCart />} />
      <Route path="/pokedex" element={<Pokedex />} />
      <Route path="/trades" element={admin(<Trades />)} />
      <Route path="*" element={<div className="ref-empty"><h2>This route is not part of this demo set</h2><p>Navigation worked locally. Use Home to review Binders, Decks, Custom Entries or Settings.</p><Link to="/">Back to Home</Link></div>} />
    </Routes></div></div>
  </div>
}
