export interface Persona {
  name: string;
  title: string;
  badges: string[];
  affiliations: { organization: string; position: string }[];
}

// 人物身份来自用户提供的“数字人咨询v2”，独立于语音与模型配置。
export const personas: Record<string, Persona> = {
  panyuan: { name: "潘垣", title: "院士", badges: ["中国工程院院士"], affiliations: [{ organization: "华中科技大学", position: "教授 · 博士生导师" }] },
  lideren: { name: "李德仁", title: "院士", badges: ["中国科学院院士", "中国工程院院士"], affiliations: [{ organization: "武汉大学", position: "教授 · 博士生导师" }] },
  zhaozisen: { name: "赵梓森", title: "院士", badges: ["中国工程院院士"], affiliations: [{ organization: "武汉邮电科学研究院", position: "原副院长 · 总工程师" }] },
  fengyucai: { name: "冯裕才", title: "", badges: ["创始人", "董事长"], affiliations: [{ organization: "武汉达梦数据股份有限公司", position: "创始人、董事长" }] },
  yangdaichang: { name: "杨代常", title: "", badges: ["教授", "董事长"], affiliations: [{ organization: "武汉大学生命科学学院", position: "教授" }, { organization: "武汉禾元生物科技股份有限公司", position: "董事长" }] },
  maxinqiang: { name: "马新强", title: "", badges: ["党委书记", "董事长"], affiliations: [{ organization: "华工科技产业股份有限公司", position: "党委书记、董事长" }] },
  yandapeng: { name: "闫大鹏", title: "", badges: ["副董事长", "总工程师"], affiliations: [{ organization: "武汉锐科光纤激光技术股份有限公司", position: "副董事长、总工程师" }] },
};

export function currentPersona(): Persona {
  // 部署路径优先，兼容旧服务器的模型 avatar_id；不接受 URL 查询串冒充人物。
  const pathId = import.meta.env.BASE_URL.split("/").filter(Boolean)[0];
  const avatarId = import.meta.env.VITE_AVATAR_ID;
  return personas[pathId] ?? personas[avatarId === "dameng" ? "fengyucai" : avatarId ?? ""] ?? {
    name: "数字人", title: "", badges: [], affiliations: [],
  };
}
