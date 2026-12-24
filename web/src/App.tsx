import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { CartProvider } from './context/CartContext';
import { CustomerProvider } from './context/CustomerContext';
import { CustomerApp } from './pages/CustomerApp';
import { AdminDashboard } from './pages/AdminDashboard';
import { PosCashier } from './pages/PosCashier';
import { DriverApp } from './pages/DriverApp';

export default function App() {
  return (
    <CustomerProvider>
      <CartProvider>
        <HashRouter>
          <Routes>
            <Route path="/" element={<CustomerApp />} />
            <Route path="/pos" element={<PosCashier />} />
            <Route path="/admin" element={<AdminDashboard />} />
            <Route path="/driver" element={<DriverApp />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </HashRouter>
      </CartProvider>
    </CustomerProvider>
  );
}
