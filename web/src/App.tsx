import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { CartProvider } from './context/CartContext';
import { CustomerProvider } from './context/CustomerContext';
import { CustomerApp } from './pages/CustomerApp';
import { PlaceholderRolePage } from './components/PlaceholderRolePage';

export default function App() {
  return (
    <CustomerProvider>
      <CartProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<CustomerApp />} />
            <Route
              path="/pos"
              element={
                <PlaceholderRolePage
                  title="واجهة الكاشير (POS)"
                  stepLabel="الخطوة F2"
                  description="شاشة البيع السريع داخل المحل مع تعديل السعر حسب الصلاحية والدفع الجزئي/الدين وطباعة الفاتورة الحرارية 80mm."
                />
              }
            />
            <Route
              path="/admin"
              element={
                <PlaceholderRolePage
                  title="لوحة المعلم الرئيسي"
                  stepLabel="الخطوة F3"
                  description="إدارة الطلبات لايف، إسناد شب التوصيل، دفتر الديون، الجرد اليومي، إيقاف الأصناف، حظر الزبائن، وإعدادات المحل."
                />
              }
            />
            <Route
              path="/driver"
              element={
                <PlaceholderRolePage
                  title="واجهة شب التوصيل"
                  stepLabel="الخطوة F4"
                  description="عرض الطلبات المسندة للشب فقط مع العنوان والمبلغ المطلوب وتأكيد التسليم والتحصيل."
                />
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </CartProvider>
    </CustomerProvider>
  );
}
