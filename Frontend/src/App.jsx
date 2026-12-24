import { Route, Routes } from 'react-router-dom';
import MainLayout from './layouts/MainLayout.jsx';
import OverviewPage from './pages/OverviewPage.jsx';
import ShipmentsPage from './pages/ShipmentsPage.jsx';
import ShipmentDetailPage from './pages/ShipmentDetailPage.jsx';
import ConversationsPage from './pages/ConversationsPage.jsx';
import VoiceCallsPage from './pages/VoiceCallsPage.jsx';
import TimelinePage from './pages/TimelinePage.jsx';
import BrandsPage from './pages/BrandsPage.jsx';
import AnalyticsPage from './pages/AnalyticsPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';

export default function App() {
  return (
    <Routes>
      <Route element={<MainLayout />}>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/shipments" element={<ShipmentsPage />} />
        <Route path="/shipments/:awb" element={<ShipmentDetailPage />} />
        <Route path="/conversations" element={<ConversationsPage />} />
        <Route path="/conversations/:id" element={<ConversationsPage />} />
        <Route path="/voice-calls" element={<VoiceCallsPage />} />
        <Route path="/timeline" element={<TimelinePage />} />
        <Route path="/brands" element={<BrandsPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
