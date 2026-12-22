// The way into src/modules/orders (design doc 03 §5): baskets and holding seats (./holds.ts).
export {
  EXPIRE_BATCH,
  expireCarts,
  getCart,
  hasOpenCart,
  holdSeats,
  releaseSeats,
  seatHoldMinutes,
  type Cart,
  type CartPlace,
  type CartSeat,
  type HoldInput,
} from "./holds";
export { setPlaces, type PlacesInput } from "./places";
export { hashToken, newToken, TOKEN_PATTERN } from "./token";
export { checkout, type CheckoutInput, type PlacedOrder } from "./checkout";
export { announceOrder, type OrderLiveMessage } from "./live";
export { findOrder, type OrderLineView, type OrderPaymentView, type OrderTicketView, type OrderView } from "./view";
export { confirmOrder, stillHeld } from "./confirm";
export { BASKET_RETENTION_DAYS, pruneOldOrders, UNPAID_ORDER_RETENTION_DAYS } from "./retention";
export {
  cancelOrder,
  countNeedingAttention,
  getOrderDetail,
  listOrders,
  ORDER_PAGE_SIZE,
  resendConfirmation,
  resolveAttention,
  setOrderNote,
  type OrderDetail,
  type OrderFilters,
  type OrderRow,
} from "./admin";
export { countFailedConfirmations, MAX_RESEND_AT_ONCE, resendFailedConfirmations } from "./failed-mails";
export {
  reconcileRefunds,
  recordRefund,
  refundOrderViaProvider,
  refundViaProvider,
  settleRefundByHand,
  type OrderRefundResult,
  type ProviderRefundResult,
  type RefundInput,
  type RefundView,
} from "./refunds";
export { cancelImpact, cancelPerformance, type CancelImpact, type CancelPerformanceResult } from "./performance-cancel";
export { renderTicketPdf } from "./ticket-pdf";
export { codeFromQr, ticketPublicKey, ticketQr } from "./ticket-code";
export {
  decideScan,
  listScannablePerformances,
  scanQr,
  searchScanTickets,
  type CheckInLiveMessage,
  type ScanCounts,
  type ScanInput,
  type ScanOutcome,
  type ScanPerformance,
  type ScanResult,
  type ScanSearchHit,
  type ScannedTicket,
  type SeatLabel,
} from "./scan";
export {
  ANONYMOUS_BUYER,
  BOX_OFFICE_PAYMENTS,
  boxOfficeTicketTypes,
  findBoxOfficePerformance,
  sellAtBoxOffice,
  type BoxOfficeInput,
  type BoxOfficeOrder,
  type BoxOfficePayment,
  type BoxOfficePerformance,
  type BoxOfficeTicketType,
} from "./box-office";
export { getHall, type Hall, type HallTicket } from "./hall";
export { guestsCsv, listGuests, type Guest, type GuestList, type GuestSeat } from "./guests";
export { renderNameCards } from "./name-cards-pdf";
export { eventSales, type EventSales, type PerformanceSales } from "./event-sales";
export { ticketsDashboard, type TicketsDashboard, type UpcomingDate } from "./dashboard";
