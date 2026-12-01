# FlexScript 控制台命令参考（第一手实测）

> 本项目用到的所有引擎命令的行为与陷阱。全部在 FlexSim 2022 中文版上实测。
> 适用于任何想直接用控制台驱动 FlexSim 的场景（不限于本 MCP 服务器）。

## 启动

```bat
flexsim.exe "模型.fsm" /maintenance nogui_flexscriptconsole < 命令.txt > 输出.txt
```

- 每条命令回显 `> 0`（状态码）；**不回显返回值**——数据用文件命令带出
- 一个进程处理完 stdin（EOF）后停在 `> ` 等待，需要显式退出：`finish(0);`
- 文件重定向和管道两种方式都可用；管道方式注意持续排空 stdout（见 README 实现要点）

## 读写数据（唯一的输出通道）

```flexscript
fileopen("D:/out.txt","w");        // w / a / r；同一时刻只能开一个文件！
fpt("TEXT");   fpr();              // 打印字符串 + 换行
fpf(1.234);    fpr();              // 打印浮点
fileclose();                       // 必须 close 才落盘
```

## 建对象 / 连线 / 改名

```flexscript
createinstance(node("/fixedresources/Source", library()), model());   // 发生器（中文版默认名"发生器1"）
createinstance(node("/fixedresources/Queue", library()), model());
createinstance(node("/fixedresources/Processor", library()), model());
createinstance(node("/fixedresources/Sink", library()), model());
objectconnect(model().subnodes[3], model().subnodes[4]);              // 模型第3、4个子节点互连
setname(last(model()), "S1");                                         // 改 ASCII 名
```

- 真模板路径在 `/fixedresources/<Type>` 下；`?Type` 是空壳类标记，`createcopy` 会复制空壳
- `getvarnode(obj,"变量名")` 可拿到对象变量的**代码节点**

## 参数注入（关键是"参数是代码节点"）

```flexscript
// 到达间隔：把默认的 exponential(0,10,...) 换成固定 1
setnodestr(getvarnode(obj, "interarrivaltime"), "return 1;");
switch_flexscript(getvarnode(obj, "interarrivaltime"), 1);
buildnodeflexscript(getvarnode(obj, "interarrivaltime"));
// 加工时间同理：变量名 "cycletime"
```

- `setvarnum` 只写存档层，运行时用的仍是模板默认——注入代码才是运行时口径
- 修改后必须 `resetmodel()`

## 跑仿真（手动步进）

```flexscript
setnodenum(node("MAIN:/project/exec/stoptime", model()), 100);
resetmodel();
for (int i = 0; i < 500; i++) { step(); }        // 每步一个事件，约产出一个实体
getnodenum(node("MAIN:/project/exec/time", model()));   // 当前仿真时间
```

- 控制台模式下没有消息循环，`go()` 不会推进仿真
- 时间会随事件跳变，按步数控制实验规模更直观

## 读统计

```flexscript
getstat(obj, "Output", 2);    // 产出数（累计输出）
getstat(obj, "Input", 2);     // 进入数
getstat(obj, "Content", 2);   // 当前存量
getstat(obj, "State", 2);
```

- **flag=2 = STAT_CURRENT**（flag 0 返回 FLT_MAX 无效哨兵，1 = 最小值）
- 统计名枚举：`function_s(obj, "enumerateStatistics", targetNode)`
- `getvarnum/getProperty` 读回不稳定，认准 `getstat`

## 存档

```flexscript
savebyname(model(), "D:/实验/产线1.fsm");
```

产出标准 `.fsm`（`flexsimtree 22.0` 头 + offset72 gzip 负载），GUI 可直接打开。

## 常见路径

```text
model()                                          模型根
model().subnodes[i]                              i 从 1 起
last(model()) / node.first / node.last
node("名字", model())                            按名取对象
MAIN:/project/exec/time                          当前仿真时间
MAIN:/project/exec/stoptime                      停止时间
MAIN:/project/exec/step                          运行速度
node.find("变量名")                              对象内搜索任意子节点
```

## 排障速查

| 现象 | 原因 |
|---|---|
| 整批命令静默不执行 | 批里有语法毒行；或启动静默期内写了 stdin |
| 响应文件写不出来 | 动作命令执行时响应文件正开着（文件接口单开限制） |
| 控制台卡死 | stdout 管道满了没人读 |
| 参数改了没效果 | 用的是 setvarnum（存档层），或没 reset |
| 统计恒为 0 / FLT_MAX | flag 用错，或对象名解析成了 NULL |
| 对象不存在 | 名字被本地化（"发生器1"），或 createcopy 建了空壳 |
