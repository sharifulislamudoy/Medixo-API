import { endpoint } from "./transport";
import * as handler0 from "./routes/admin/advertisement/handlers";
import * as handler2 from "./routes/admin/delivery-boy/earnings/handlers";
import * as handler3 from "./routes/admin/delivery-shipment/handlers";
import * as handler4 from "./routes/admin/delivery/areas/handlers";
import * as handler5 from "./routes/admin/delivery/areas/unassigned/handlers";
import * as handler6 from "./routes/admin/delivery/cities/handlers";
import * as handler7 from "./routes/admin/delivery/delivery-boys/handlers";
import * as handler8 from "./routes/admin/delivery/delivery-codes/handlers";
import * as handler9 from "./routes/admin/delivery/delivery-codes/unassigned/handlers";
import * as handler10 from "./routes/admin/delivery/zones/handlers";
import * as handler11 from "./routes/admin/dispatch/handlers";
import * as handler12 from "./routes/admin/home-sections/handlers";
import * as handler13 from "./routes/admin/marquee/handlers";
import * as handler14 from "./routes/admin/orders/handlers";
import * as handler15 from "./routes/admin/process-orders-by-time/handlers";
import * as handler16 from "./routes/admin/procurement/bulk/handlers";
import * as handler17 from "./routes/admin/procurement/handlers";
import * as handler18 from "./routes/admin/products/handlers";
import * as handler19 from "./routes/admin/products/search/handlers";
import * as handler20 from "./routes/admin/promotion-modal/handlers";
import * as handler21 from "./routes/admin/purchases/handlers";
import * as handler22 from "./routes/admin/reset-store/handlers";
import * as handler23 from "./routes/admin/vendors/handlers";
import * as handler24 from "./routes/advertisement/visible/handlers";
import * as handler26 from "./routes/brands/handlers";
import * as handler27 from "./routes/delivery/cash/summary/handlers";
import * as handler28 from "./routes/delivery/history/handlers";
import * as handler29 from "./routes/deliveryboy/earnings/handlers";
import * as handler30 from "./routes/deliveryboy/orders/handlers";
import * as handler31 from "./routes/generate-description/handlers";
import * as handler32 from "./routes/generics/handlers";
import * as handler33 from "./routes/home-sections/handlers";
import * as handler34 from "./routes/marquee/visible/handlers";
import * as handler35 from "./routes/orders/history/handlers";
import * as handler36 from "./routes/orders/handlers";
import * as handler37 from "./routes/products-for-purchase/handlers";
import * as handler38 from "./routes/products/handlers";
import * as handler39 from "./routes/products/search-suggestions/handlers";
import * as handler40 from "./routes/products/search/handlers";
import * as handler41 from "./routes/promotion-modal/handlers";
import * as handler42 from "./routes/public/areas/handlers";
import * as handler43 from "./routes/public/cities/handlers";
import * as handler44 from "./routes/public/zones/handlers";
import * as handler45 from "./routes/register/delivery-boy/handlers";
import * as handler46 from "./routes/register/handlers";
import * as handler48 from "./routes/review/pending/handlers";
import * as handler49 from "./routes/settings/handlers";
import * as handler53 from "./routes/track/handlers";
import * as handler54 from "./routes/admin/advertisement/[id]/handlers";
import * as handler55 from "./routes/admin/customers/[phone]/orders/handlers";
import * as handler56 from "./routes/admin/delivery/areas/[id]/handlers";
import * as handler57 from "./routes/admin/delivery/cities/[id]/handlers";
import * as handler58 from "./routes/admin/delivery/delivery-codes/[id]/handlers";
import * as handler59 from "./routes/admin/delivery/zones/[id]/handlers";
import * as handler60 from "./routes/admin/home-sections/[id]/products/handlers";
import * as handler61 from "./routes/admin/home-sections/[id]/handlers";
import * as handler62 from "./routes/admin/marquee/[id]/handlers";
import * as handler63 from "./routes/admin/orders/[id]/returns/handlers";
import * as handler64 from "./routes/admin/orders/[id]/handlers";
import * as handler65 from "./routes/admin/procurement/[id]/assign/handlers";
import * as handler66 from "./routes/admin/procurement/[id]/handlers";
import * as handler67 from "./routes/admin/products/[id]/handlers";
import * as handler68 from "./routes/admin/promotion-modal/[id]/handlers";
import * as handler69 from "./routes/admin/purchases/[id]/pay/handlers";
import * as handler70 from "./routes/admin/purchases/[id]/handlers";
import * as handler72 from "./routes/deliveryboy/orders/[id]/deliver-with-missing/handlers";
import * as handler73 from "./routes/deliveryboy/orders/[id]/deliver-with-return/handlers";
import * as handler74 from "./routes/deliveryboy/orders/[id]/full-return/handlers";
import * as handler75 from "./routes/deliveryboy/orders/[id]/return/handlers";
import * as handler76 from "./routes/deliveryboy/orders/[id]/handlers";
import * as handler77 from "./routes/orders/[id]/handlers";
import * as handler78 from "./routes/review/[orderId]/dismiss/handlers";
import * as handler79 from "./routes/review/[orderId]/submit/handlers";
export const routeControllers = [
  endpoint("GET", "admin/advertisement", "ADMIN", handler0.GET),
  endpoint("POST", "admin/advertisement", "ADMIN", handler0.POST),
  endpoint("GET", "admin/delivery-boy/earnings", "ADMIN", handler2.GET),
  endpoint("GET", "admin/delivery-shipment", "ADMIN", handler3.GET),
  endpoint("GET", "admin/delivery/areas", "ADMIN", handler4.GET),
  endpoint("POST", "admin/delivery/areas", "ADMIN", handler4.POST),
  endpoint("GET", "admin/delivery/areas/unassigned", "ADMIN", handler5.GET),
  endpoint("GET", "admin/delivery/cities", "ADMIN", handler6.GET),
  endpoint("POST", "admin/delivery/cities", "ADMIN", handler6.POST),
  endpoint("GET", "admin/delivery/delivery-boys", "ADMIN", handler7.GET),
  endpoint("GET", "admin/delivery/delivery-codes", "ADMIN", handler8.GET),
  endpoint("POST", "admin/delivery/delivery-codes", "ADMIN", handler8.POST),
  endpoint("GET", "admin/delivery/delivery-codes/unassigned", "ADMIN", handler9.GET),
  endpoint("GET", "admin/delivery/zones", "ADMIN", handler10.GET),
  endpoint("POST", "admin/delivery/zones", "ADMIN", handler10.POST),
  endpoint("POST", "admin/dispatch", "ADMIN", handler11.POST),
  endpoint("GET", "admin/home-sections", "ADMIN", handler12.GET),
  endpoint("POST", "admin/home-sections", "ADMIN", handler12.POST),
  endpoint("GET", "admin/marquee", "ADMIN", handler13.GET),
  endpoint("POST", "admin/marquee", "ADMIN", handler13.POST),
  endpoint("GET", "admin/orders", "ADMIN", handler14.GET),
  endpoint("POST", "admin/process-orders-by-time", "ADMIN", handler15.POST),
  endpoint("POST", "admin/procurement/bulk", "ADMIN", handler16.POST),
  endpoint("GET", "admin/procurement", "ADMIN", handler17.GET),
  endpoint("POST", "admin/procurement", "ADMIN", handler17.POST),
  endpoint("GET", "admin/products", "ADMIN", handler18.GET),
  endpoint("POST", "admin/products", "ADMIN", handler18.POST),
  endpoint("GET", "admin/products/search", "ADMIN", handler19.GET),
  endpoint("GET", "admin/promotion-modal", "ADMIN", handler20.GET),
  endpoint("POST", "admin/promotion-modal", "ADMIN", handler20.POST),
  endpoint("GET", "admin/purchases", "ADMIN", handler21.GET),
  endpoint("POST", "admin/purchases", "ADMIN", handler21.POST),
  endpoint("POST", "admin/reset-store", "ADMIN", handler22.POST),
  endpoint("GET", "admin/vendors", "ADMIN", handler23.GET),
  endpoint("GET", "advertisement/visible", "ALL", handler24.GET),
  endpoint("GET", "brands", "ALL", handler26.GET),
  endpoint("GET", "delivery/cash/summary", "DELIVERY_BOY", handler27.GET),
  endpoint("GET", "delivery/history", "DELIVERY_BOY", handler28.GET),
  endpoint("GET", "deliveryboy/earnings", "DELIVERY_BOY", handler29.GET),
  endpoint("GET", "deliveryboy/orders", "DELIVERY_BOY", handler30.GET),
  endpoint("POST", "generate-description", "ADMIN", handler31.POST),
  endpoint("GET", "generics", "ALL", handler32.GET),
  endpoint("GET", "home-sections", "ALL", handler33.GET),
  endpoint("GET", "marquee/visible", "ALL", handler34.GET),
  endpoint("GET", "orders/history", "SHOP_OWNER", handler35.GET),
  endpoint("POST", "orders", "SHOP_OWNER", handler36.POST),
  endpoint("GET", "products-for-purchase", "ADMIN", handler37.GET),
  endpoint("GET", "products", "ALL", handler38.GET),
  endpoint("POST", "products/search-suggestions", "ADMIN", handler39.POST),
  endpoint("GET", "products/search", "ALL", handler40.GET),
  endpoint("GET", "promotion-modal", "ALL", handler41.GET),
  endpoint("GET", "public/areas", "PUBLIC", handler42.GET),
  endpoint("GET", "public/cities", "PUBLIC", handler43.GET),
  endpoint("GET", "public/zones", "PUBLIC", handler44.GET),
  endpoint("POST", "register/delivery-boy", "PUBLIC", handler45.POST),
  endpoint("POST", "register", "PUBLIC", handler46.POST),
  endpoint("GET", "review/pending", "SHOP_OWNER", handler48.GET),
  endpoint("GET", "settings", "ALL", handler49.GET),
  endpoint("PUT", "settings", "ADMIN", handler49.PUT),
  endpoint("POST", "track", "ALL", handler53.POST),
  endpoint("PUT", "admin/advertisement/:id", "ADMIN", handler54.PUT),
  endpoint("DELETE", "admin/advertisement/:id", "ADMIN", handler54.DELETE),
  endpoint("GET", "admin/customers/:phone/orders", "ADMIN", handler55.GET),
  endpoint("PUT", "admin/delivery/areas/:id", "ADMIN", handler56.PUT),
  endpoint("DELETE", "admin/delivery/areas/:id", "ADMIN", handler56.DELETE),
  endpoint("PUT", "admin/delivery/cities/:id", "ADMIN", handler57.PUT),
  endpoint("DELETE", "admin/delivery/cities/:id", "ADMIN", handler57.DELETE),
  endpoint("PUT", "admin/delivery/delivery-codes/:id", "ADMIN", handler58.PUT),
  endpoint("DELETE", "admin/delivery/delivery-codes/:id", "ADMIN", handler58.DELETE),
  endpoint("PUT", "admin/delivery/zones/:id", "ADMIN", handler59.PUT),
  endpoint("DELETE", "admin/delivery/zones/:id", "ADMIN", handler59.DELETE),
  endpoint("POST", "admin/home-sections/:id/products", "ADMIN", handler60.POST),
  endpoint("DELETE", "admin/home-sections/:id/products", "ADMIN", handler60.DELETE),
  endpoint("GET", "admin/home-sections/:id", "ADMIN", handler61.GET),
  endpoint("PUT", "admin/home-sections/:id", "ADMIN", handler61.PUT),
  endpoint("DELETE", "admin/home-sections/:id", "ADMIN", handler61.DELETE),
  endpoint("PUT", "admin/marquee/:id", "ADMIN", handler62.PUT),
  endpoint("DELETE", "admin/marquee/:id", "ADMIN", handler62.DELETE),
  endpoint("GET", "admin/orders/:id/returns", "ADMIN", handler63.GET),
  endpoint("GET", "admin/orders/:id", "ADMIN", handler64.GET),
  endpoint("PUT", "admin/orders/:id", "ADMIN", handler64.PUT),
  endpoint("PATCH", "admin/orders/:id", "ADMIN", handler64.PATCH),
  endpoint("DELETE", "admin/orders/:id", "ADMIN", handler64.DELETE),
  endpoint("GET", "admin/procurement/:id/assign", "ADMIN", handler65.GET),
  endpoint("PUT", "admin/procurement/:id/assign", "ADMIN", handler65.PUT),
  endpoint("GET", "admin/procurement/:id", "ADMIN", handler66.GET),
  endpoint("PUT", "admin/procurement/:id", "ADMIN", handler66.PUT),
  endpoint("DELETE", "admin/procurement/:id", "ADMIN", handler66.DELETE),
  endpoint("PUT", "admin/products/:id", "ADMIN", handler67.PUT),
  endpoint("DELETE", "admin/products/:id", "ADMIN", handler67.DELETE),
  endpoint("PUT", "admin/promotion-modal/:id", "ADMIN", handler68.PUT),
  endpoint("DELETE", "admin/promotion-modal/:id", "ADMIN", handler68.DELETE),
  endpoint("POST", "admin/purchases/:id/pay", "ADMIN", handler69.POST),
  endpoint("GET", "admin/purchases/:id", "ADMIN", handler70.GET),
  endpoint("PUT", "admin/purchases/:id", "ADMIN", handler70.PUT),
  endpoint("DELETE", "admin/purchases/:id", "ADMIN", handler70.DELETE),
  endpoint("POST", "deliveryboy/orders/:id/deliver-with-missing", "DELIVERY_BOY", handler72.POST),
  endpoint("POST", "deliveryboy/orders/:id/deliver-with-return", "DELIVERY_BOY", handler73.POST),
  endpoint("POST", "deliveryboy/orders/:id/full-return", "DELIVERY_BOY", handler74.POST),
  endpoint("POST", "deliveryboy/orders/:id/return", "DELIVERY_BOY", handler75.POST),
  endpoint("PATCH", "deliveryboy/orders/:id", "DELIVERY_BOY", handler76.PATCH),
  endpoint("GET", "orders/:id", "SHOP_OWNER", handler77.GET),
  endpoint("PATCH", "orders/:id", "SHOP_OWNER", handler77.PATCH),
  endpoint("PUT", "orders/:id", "SHOP_OWNER", handler77.PUT),
  endpoint("PATCH", "review/:orderId/dismiss", "SHOP_OWNER", handler78.PATCH),
  endpoint("PATCH", "review/:orderId/submit", "SHOP_OWNER", handler79.PATCH),
];
