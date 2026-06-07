const express = require("express");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3457;

// ======== Mock 数据 ========

const packages = {
  "P001": { id: "P001", userId: "zhangsan", status: "运输中", location: "北京分拣中心", courierId: "C01", canRefund: false },
  "P002": { id: "P002", userId: "zhangsan", status: "已签收", location: "已签收", courierId: "C02", canRefund: true },
  "P003": { id: "P003", userId: "zhangsan", status: "待揽收", location: "等待快递员上门", courierId: null, canRefund: true },
  "P004": { id: "P004", userId: "lisi", status: "派送中", location: "朝阳区配送站", courierId: "C03", canRefund: false },
};

const couriers = {
  "C01": { id: "C01", name: "张师傅", phone: "13800001111", rating: 4.8 },
  "C02": { id: "C02", name: "李师傅", phone: "13800002222", rating: 3.2 },
  "C03": { id: "C03", name: "王师傅", phone: "13800003333", rating: 4.9 },
};

const complaints = [];

// ======== API ========

// 查快递
app.get("/api/package/:packageId", (req, res) => {
  const pkg = packages[req.params.packageId];
  if (!pkg) return res.status(404).json({ error: "快递单号不存在" });
  res.json(pkg);
});

// 查用户所有快递
app.get("/api/packages", (req, res) => {
  const { userId } = req.query;
  const list = Object.values(packages).filter((p) => p.userId === userId);
  res.json({ userId, packages: list, total: list.length });
});

// 检查是否可退款
app.get("/api/package/:packageId/refund-check", (req, res) => {
  const pkg = packages[req.params.packageId];
  if (!pkg) return res.status(404).json({ error: "快递单号不存在" });

  if (pkg.status === "已签收") {
    return res.json({ packageId: pkg.id, canRefund: true, reason: "已签收且在退款期内（7天内）", nextStep: "create_refund" });
  }
  if (pkg.status === "待揽收") {
    return res.json({ packageId: pkg.id, canRefund: true, reason: "尚未揽收，可直接取消", nextStep: "create_refund" });
  }
  res.json({ packageId: pkg.id, canRefund: false, reason: `快递状态为「${pkg.status}」，不支持直接退款，建议先联系快递员`, nextStep: "query_courier" });
});

// 创建投诉
app.post("/api/complaint", (req, res) => {
  const { packageId, courierId, reason, userId } = req.body;
  const complaint = {
    id: `COMP${complaints.length + 1}`,
    packageId,
    courierId,
    reason,
    userId,
    createdAt: new Date().toISOString(),
    status: "已受理",
  };
  complaints.push(complaint);
  res.json(complaint);
});

// 查快递员
app.get("/api/courier/:courierId", (req, res) => {
  const c = couriers[req.params.courierId];
  if (!c) return res.status(404).json({ error: "快递员不存在" });
  res.json(c);
});

// 健康检查
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "delivery-service", version: "1.0.0" });
});

app.listen(PORT, () => {
  console.log(`📦 delivery-service REST API → http://localhost:${PORT}`);
  console.log(`   GET  /api/package/:id          查快递`);
  console.log(`   GET  /api/packages?userId=      查用户所有快递`);
  console.log(`   GET  /api/package/:id/refund-check  退款检查`);
  console.log(`   POST /api/complaint             创建投诉`);
  console.log(`   GET  /api/courier/:id           查快递员`);
});
