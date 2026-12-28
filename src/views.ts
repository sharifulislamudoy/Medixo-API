import { endpoint } from "./transport";
import { currentUser } from "./lib/context";
import * as queries from "./queries";
export const viewControllers = [
  endpoint("GET", "views/NewArrivals-product-findMany", "SHOP_OWNER", async request => {
    return Response.json(await queries.readNewarrivalsProductFindmany());
  }),
  endpoint("GET", "views/public-products-slug-product-findUnique", "SHOP_OWNER", async request => {
    const search = new URL(request.url).searchParams;
    const slug = search.get("slug");
    if (!slug) return Response.json({error:"Missing slug"},{status:400});
    return Response.json(await queries.readPublicProductsSlugProductFindunique(slug));
  }),
  endpoint("GET", "views/public-products-slug-product-findUnique-2", "SHOP_OWNER", async request => {
    const search = new URL(request.url).searchParams;
    const slug = search.get("slug");
    if (!slug) return Response.json({error:"Missing slug"},{status:400});
    return Response.json(await queries.readPublicProductsSlugProductFindunique2(slug));
  }),
  endpoint("GET", "views/public-products-slug-product-findMany", "SHOP_OWNER", async request => {
    const search = new URL(request.url).searchParams;
    const genericId = search.get("genericId");
    if (!genericId) return Response.json({error:"Missing genericId"},{status:400});
    const currentSlug = search.get("currentSlug");
    if (!currentSlug) return Response.json({error:"Missing currentSlug"},{status:400});
    return Response.json(await queries.readPublicProductsSlugProductFindmany(genericId, currentSlug));
  }),
  endpoint("GET", "views/public-products-slug-product-findMany-2", "SHOP_OWNER", async request => {
    const search = new URL(request.url).searchParams;
    const genericId = search.get("genericId");
    if (!genericId) return Response.json({error:"Missing genericId"},{status:400});
    const brandId = search.get("brandId");
    if (!brandId) return Response.json({error:"Missing brandId"},{status:400});
    const currentSlug = search.get("currentSlug");
    if (!currentSlug) return Response.json({error:"Missing currentSlug"},{status:400});
    return Response.json(await queries.readPublicProductsSlugProductFindmany2(genericId, brandId, currentSlug));
  }),
  endpoint("GET", "views/public-products-slug-product-findUnique-3", "SHOP_OWNER", async request => {
    const search = new URL(request.url).searchParams;
    const slug = search.get("slug");
    if (!slug) return Response.json({error:"Missing slug"},{status:400});
    return Response.json(await queries.readPublicProductsSlugProductFindunique3(slug));
  }),
  endpoint("GET", "views/related-products", "SHOP_OWNER", async request => {
    const slug = new URL(request.url).searchParams.get("slug");
    if (!slug) return Response.json({error:"Missing slug"},{status:400});
    return Response.json(await queries.readRelatedProducts(slug));
  }),
  endpoint("GET", "views/public-advertisement-slug-advertisement-findUnique", "SHOP_OWNER", async request => {
    const search = new URL(request.url).searchParams;
    const slug = search.get("slug");
    if (!slug) return Response.json({error:"Missing slug"},{status:400});
    return Response.json(await queries.readPublicAdvertisementSlugAdvertisementFindunique(slug));
  }),
  endpoint("GET", "views/dashboard-admin-user-count", "ADMIN", async request => {
    return Response.json(await queries.readDashboardAdminUserCount());
  }),
  endpoint("GET", "views/dashboard-admin-user-count-2", "ADMIN", async request => {
    return Response.json(await queries.readDashboardAdminUserCount2());
  }),
  endpoint("GET", "views/dashboard-admin-order-count", "ADMIN", async request => {
    return Response.json(await queries.readDashboardAdminOrderCount());
  }),
  endpoint("GET", "views/dashboard-admin-users-user-findMany", "ADMIN", async request => {
    return Response.json(await queries.readDashboardAdminUsersUserFindmany());
  }),
  endpoint("GET", "views/dashboard-admin-reviews-order-findMany", "ADMIN", async request => {
    return Response.json(await queries.readDashboardAdminReviewsOrderFindmany());
  }),
  endpoint("GET", "views/dashboard-admin-user-activities-user-findMany", "ADMIN", async request => {
    return Response.json(await queries.readDashboardAdminUserActivitiesUserFindmany());
  }),
  endpoint("GET", "views/public-delivery-boy-leaderboard-user-findMany", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicDeliveryBoyLeaderboardUserFindmany(actor));
  }),
  endpoint("GET", "views/public-delivery-boy-leaderboard-order-groupBy", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicDeliveryBoyLeaderboardOrderGroupby(actor));
  }),
  endpoint("GET", "views/public-orders-user-findUnique", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicOrdersUserFindunique(actor));
  }),
  endpoint("GET", "views/public-orders-order-findMany", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    if (!actor.deliveryCodeId) return Response.json({error:"No assigned delivery code"},{status:403});
    return Response.json(await queries.readPublicOrdersOrderFindmany(actor));
  }),
  endpoint("GET", "views/public-cash-user-findUnique", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicCashUserFindunique(actor));
  }),
  endpoint("GET", "views/public-cash-order-findMany", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    if (!actor.deliveryCodeId) return Response.json({error:"No assigned delivery code"},{status:403});
    return Response.json(await queries.readPublicCashOrderFindmany(actor));
  }),
  endpoint("GET", "views/public-delivery-boy-history-user-findUnique", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicDeliveryBoyHistoryUserFindunique(actor));
  }),
  endpoint("GET", "views/public-delivery-boy-history-order-findMany", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    if (!actor.deliveryCodeId) return Response.json({error:"No assigned delivery code"},{status:403});
    return Response.json(await queries.readPublicDeliveryBoyHistoryOrderFindmany(actor));
  }),
  endpoint("GET", "views/public-orders-id-user-findUnique", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicOrdersIdUserFindunique(actor));
  }),
  endpoint("GET", "views/public-orders-id-order-findUnique", "DELIVERY_BOY", async request => {
    const search = new URL(request.url).searchParams;
    const id = search.get("id");
    if (!id) return Response.json({error:"Missing id"},{status:400});
    const actor = currentUser.getStore()!;
    if (!actor.deliveryCodeId) return Response.json({error:"No assigned delivery code"},{status:403});
    return Response.json(await queries.readPublicOrdersIdOrderFindunique(id, actor));
  }),
  endpoint("GET", "views/public-orders-id-return-user-findUnique", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicOrdersIdReturnUserFindunique(actor));
  }),
  endpoint("GET", "views/public-orders-id-return-order-findUnique", "DELIVERY_BOY", async request => {
    const search = new URL(request.url).searchParams;
    const id = search.get("id");
    if (!id) return Response.json({error:"Missing id"},{status:400});
    const actor = currentUser.getStore()!;
    if (!actor.deliveryCodeId) return Response.json({error:"No assigned delivery code"},{status:403});
    return Response.json(await queries.readPublicOrdersIdReturnOrderFindunique(id, actor));
  }),
  endpoint("GET", "views/public-orders-id-missing-order-findUnique", "DELIVERY_BOY", async request => {
    const search = new URL(request.url).searchParams;
    const id = search.get("id");
    if (!id) return Response.json({error:"Missing id"},{status:400});
    const actor = currentUser.getStore()!;
    if (!actor.deliveryCodeId) return Response.json({error:"No assigned delivery code"},{status:403});
    return Response.json(await queries.readPublicOrdersIdMissingOrderFindunique(id, actor));
  }),
  endpoint("GET", "views/public-orders-id-missing-user-findUnique", "DELIVERY_BOY", async request => {
    const actor = currentUser.getStore()!;
    return Response.json(await queries.readPublicOrdersIdMissingUserFindunique(actor));
  }),
];
