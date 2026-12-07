export const recognitionMethods = {
  auto: {
    id: 'auto',
    label: '自动识别',
    scenario: '适合巡查整张底图，或复核已保存区域中的自动识别结果。',
    features: '先进行全图轮廓识别，再补查证据充分的断续点列。',
    range: '核对局部时可选择已保存区域，结果按该区域的边界筛选。',
    limitations: '断点较多或端部回波缺失的架体可能需要用断续点列方式单独复核。',
  },
  contour: {
    id: 'contour',
    label: '轮廓清晰的书架',
    scenario: '适合长边连续或只有小断口的架体。',
    features: '沿栅格回波轮廓拟合书架四角。',
    range: '选框尽量包含完整架体、两端及两侧通道。',
    limitations: '轮廓断开成多组孤立点时可能漏识，跨出目标边界的架体不会纳入候选。',
  },
  'sparse-pairs': {
    id: 'sparse-pairs',
    label: '断续点列的书架',
    scenario: '适合轮廓断开、长边留下重复点组且多排大致对齐的架体。',
    features: '先用邻排建立整组参照，再回原图核对本排回波。双、单、缺分别表示该位置有两侧、单侧或没有实测回波。',
    range: '选框包含完整架长和两侧通道，有条件时一并框入相邻各排。',
    limitations: '虚线表示仍需复核的预计范围。排内错位或存在分段疑点时，只能定位并手动分段标注。',
  },
};

export const recognitionMethodIds = {
  all: ['auto'],
  region: ['auto', 'contour', 'sparse-pairs'],
  box: ['contour', 'sparse-pairs'],
};
