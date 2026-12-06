import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable"

/**
 * Preview networking self-test for the Thinking Glasses bridge.
 *
 * Shows, in the Lens, the last value the local companion pushed, and sends a
 * value back when the "Send to companion" block is pinched. Tries WebSocket
 * first and falls back to HTTP polling if the socket never opens.
 */
@component
export class NetTest extends BaseScriptComponent {
  @input
  @hint("Bridge host:port")
  bridgeAddress: string = "127.0.0.1:8787"

  private internetModule: InternetModule = require("LensStudio:InternetModule")
  private socket: WebSocket | null = null
  private transport: string = "none"
  private status: string = "starting"
  private lastValue: string = "-"
  private lastAck: string = "-"
  private lastAgentEvent: string = "-"
  private received: number = 0
  private clicks: number = 0
  private pollSeq: number = 0
  private text: Text
  private polling: boolean = false

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.onStart())
  }

  private onStart(): void {
    const root = this.getSceneObject()
    const camera = this.findCamera()
    if (camera) {
      const t = camera.getTransform()
      const pos = t.getWorldPosition().add(t.back.uniformScale(70))
      root.getTransform().setWorldPosition(pos)
      root.getTransform().setWorldRotation(t.getWorldRotation())
    }

    const textObj = global.scene.createSceneObject("NetTestText")
    textObj.setParent(root)
    textObj.layer = root.layer
    textObj.getTransform().setLocalPosition(new vec3(0, 6, 0))
    this.text = textObj.createComponent("Component.Text") as Text
    this.text.size = 40
    this.text.textFill.color = new vec4(1, 1, 1, 1)
    this.text.horizontalAlignment = HorizontalAlignment.Center

    const button = global.scene.createSceneObject("NetTestSendButton")
    button.setParent(root)
    button.layer = root.layer
    button.getTransform().setLocalPosition(new vec3(0, -10, 0))
    const label = button.createComponent("Component.Text") as Text
    label.size = 48
    label.text = "[ Send to companion ]"
    label.textFill.color = new vec4(0.5, 1, 0.8, 1)
    const collider = button.createComponent("Physics.ColliderComponent") as ColliderComponent
    const shape = Shape.createBoxShape()
    shape.size = new vec3(24, 6, 2)
    collider.shape = shape
    collider.fitVisual = false
    collider.intangible = false
    const interactable = button.createComponent(Interactable.getTypeName()) as Interactable
    interactable.colliders = [collider]
    interactable.onTriggerEnd.add(() => this.sendClick())

    this.render()
    this.connectSocket()
  }

  private findCamera(): SceneObject | null {
    const visit = (obj: SceneObject): SceneObject | null => {
      if (obj.getComponent("Component.Camera")) return obj
      for (let i = 0; i < obj.getChildrenCount(); i++) {
        const hit = visit(obj.getChild(i))
        if (hit) return hit
      }
      return null
    }
    for (let i = 0; i < global.scene.getRootObjectsCount(); i++) {
      const hit = visit(global.scene.getRootObject(i))
      if (hit) return hit
    }
    return null
  }

  private connectSocket(): void {
    const url = "ws://" + this.bridgeAddress + "/"
    this.status = "ws connecting " + url
    this.render()
    let opened = false
    try {
      const socket = this.internetModule.createWebSocket(url)
      this.socket = socket
      socket.binaryType = "blob"
      socket.onopen = () => {
        opened = true
        this.transport = "websocket"
        this.status = "ws open"
        print("[NetTest] websocket open " + url)
        socket.send(JSON.stringify({ type: "hello", client: "net-test" }))
        this.render()
      }
      socket.onmessage = async (event) => {
        const data = event.data instanceof Blob ? await event.data.text() : (event.data as string)
        this.onEvent(data)
      }
      socket.onclose = () => {
        print("[NetTest] websocket closed (opened=" + opened + ")")
        this.socket = null
        if (!opened) this.startPolling("ws closed before open")
        else {
          this.status = "ws closed"
          this.render()
        }
      }
      socket.onerror = () => {
        print("[NetTest] websocket error")
        if (!opened) this.startPolling("ws error")
      }
    } catch (e) {
      print("[NetTest] createWebSocket threw: " + e)
      this.startPolling("ws threw: " + e)
    }
  }

  private startPolling(reason: string): void {
    if (this.polling) return
    this.polling = true
    this.transport = "http-poll"
    this.status = "fallback http polling (" + reason + ")"
    print("[NetTest] " + this.status)
    this.render()
    const tick = this.createEvent("DelayedCallbackEvent")
    const poll = async () => {
      try {
        const res = await this.internetModule.fetch("http://" + this.bridgeAddress + "/poll?since=" + this.pollSeq, { method: "GET" })
        const body = await res.json()
        this.pollSeq = body.seq
        for (const e of body.events) this.onEvent(JSON.stringify(e))
        this.status = "http polling ok"
      } catch (e) {
        this.status = "http poll failed: " + e
        print("[NetTest] " + this.status)
      }
      this.render()
      tick.reset(0.5)
    }
    tick.bind(() => poll())
    tick.reset(0.1)
  }

  private onEvent(raw: string): void {
    let msg: any
    try {
      msg = JSON.parse(raw)
    } catch (e) {
      print("[NetTest] bad message: " + raw)
      return
    }
    this.received++
    print("[NetTest] received " + raw)
    if (msg.type === "net_test") this.lastValue = String(msg.value)
    else if (msg.type === "net_test_ack") this.lastAck = String(msg.value)
    else if (msg.type === "agent_spawn" || msg.type === "agent_activity") {
      this.lastAgentEvent = msg.type + " " + msg.agentId + (msg.label ? " '" + msg.label + "'" : "") + (msg.building ? " @" + msg.building : "") + (msg.file ? " " + msg.file : "")
    }
    this.render()
  }

  private async sendClick(): Promise<void> {
    this.clicks++
    const value = "lens-click-" + this.clicks + "-" + Math.floor(getTime() * 1000)
    const msg = { type: "net_test_click", value: value }
    print("[NetTest] sending " + JSON.stringify(msg))
    if (this.socket && this.socket.readyState === 1) {
      this.socket.send(JSON.stringify(msg))
    } else {
      try {
        const res = await this.internetModule.fetch("http://" + this.bridgeAddress + "/answer", {
          method: "POST",
          body: JSON.stringify(msg),
          headers: { "Content-Type": "application/json" },
        })
        const body = await res.json()
        for (const e of body.replies) this.onEvent(JSON.stringify(e))
      } catch (e) {
        this.status = "send failed: " + e
        print("[NetTest] " + this.status)
      }
    }
    this.render()
  }

  private render(): void {
    if (!this.text) return
    this.text.text =
      "NET TEST  [" + this.transport + "]  " + this.status +
      "\nfrom companion: " + this.lastValue + "   (messages: " + this.received + ")" +
      "\nack from companion: " + this.lastAck + "   (clicks: " + this.clicks + ")" +
      "\nagent event: " + this.lastAgentEvent
  }
}
