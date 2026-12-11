/**
 * A small popup menu for right-clicks on parts, in the canvas and in the tree.
 *
 * The menu knows nothing about parts: the viewer hands it labelled entries with
 * their actions. It only places itself, takes the input meant for it while open
 * and closes when the user turns to something else. All its document listeners
 * exist only while it is open, so a closed menu costs nothing.
 */

/** Gap (px) between the cursor and the menu, so the release of the click that
 * opened it does not land on an entry. */
const CURSOR_GAP_PX = 2;

/** Distance (px) the menu keeps from the edges of the viewer. */
const EDGE_MARGIN_PX = 4;

/** One entry of a {@link ContextMenu}. */
export interface ContextMenuEntry {
  label: string;
  enabled: boolean;
  action: () => void;
}

export class ContextMenu {
  /** The viewer's root element: the menu lives in it and stays inside it. */
  private readonly root: HTMLElement;
  private menu: HTMLDivElement | null = null;
  private entries: ContextMenuEntry[] = [];
  private rows: HTMLElement[] = [];
  /** The row the mouse or the arrow keys point at, -1 for none. */
  private active = -1;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  isOpen(): boolean {
    return this.menu !== null;
  }

  /**
   * Open the menu at a client position, replacing a menu that is open.
   * @param clientX - horizontal client coordinate of the click.
   * @param clientY - vertical client coordinate of the click.
   * @param entries - the entries, top to bottom.
   */
  open(clientX: number, clientY: number, entries: ContextMenuEntry[]): void {
    this.close();
    this.entries = entries;

    const menu = document.createElement("div");
    menu.className = "tcv_context_menu";
    menu.setAttribute("role", "menu");
    this.rows = entries.map((entry, index) => {
      const row = document.createElement("div");
      row.className = "tcv_context_menu_entry";
      row.setAttribute("role", "menuitem");
      row.textContent = entry.label;
      if (!entry.enabled) {
        row.classList.add("tcv_context_menu_disabled");
        row.setAttribute("aria-disabled", "true");
      }
      row.addEventListener("pointerenter", () => this.setActive(index));
      row.addEventListener("pointerleave", () => this.setActive(-1));
      row.addEventListener("click", () => this.choose(index));
      menu.appendChild(row);
      return row;
    });
    this.menu = menu;
    this.root.appendChild(menu);
    this.place(menu, clientX + CURSOR_GAP_PX, clientY + CURSOR_GAP_PX);

    document.addEventListener("pointerdown", this.onPointerDown, true);
    document.addEventListener("wheel", this.close, true);
    // Scrolling the tree or the page moves the row or part the menu points at
    document.addEventListener("scroll", this.close, true);
    document.addEventListener("keydown", this.onKeyDown, true);
    document.addEventListener("contextmenu", this.onContextMenu, true);
    window.addEventListener("blur", this.close);
    window.addEventListener("resize", this.close);
  }

  /** Close the menu; nothing happens when it is closed already. */
  close = (): void => {
    if (this.menu === null) return;
    this.menu.remove();
    this.menu = null;
    this.entries = [];
    this.rows = [];
    this.active = -1;
    document.removeEventListener("pointerdown", this.onPointerDown, true);
    document.removeEventListener("wheel", this.close, true);
    document.removeEventListener("scroll", this.close, true);
    document.removeEventListener("keydown", this.onKeyDown, true);
    document.removeEventListener("contextmenu", this.onContextMenu, true);
    window.removeEventListener("blur", this.close);
    window.removeEventListener("resize", this.close);
  };

  dispose(): void {
    this.close();
  }

  /**
   * Put the menu's top left corner at a client position, moved left and up as
   * far as needed to keep it inside the viewer (and the browser window). The
   * menu is `position: fixed`; the correction after the first placement also
   * covers a transformed ancestor, which turns fixed into relative to itself.
   */
  private place(menu: HTMLDivElement, clientX: number, clientY: number): void {
    const bounds = this.root.getBoundingClientRect();
    const right = Math.min(bounds.right, window.innerWidth) - EDGE_MARGIN_PX;
    const bottom = Math.min(bounds.bottom, window.innerHeight) - EDGE_MARGIN_PX;
    const left = Math.max(bounds.left, 0) + EDGE_MARGIN_PX;
    const top = Math.max(bounds.top, 0) + EDGE_MARGIN_PX;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const x = Math.max(left, Math.min(clientX, right - width));
    const y = Math.max(top, Math.min(clientY, bottom - height));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    const placed = menu.getBoundingClientRect();
    menu.style.left = `${2 * x - placed.left}px`;
    menu.style.top = `${2 * y - placed.top}px`;
  }

  private setActive(index: number): void {
    if (this.active >= 0) {
      this.rows[this.active]?.classList.remove("tcv_context_menu_active");
    }
    this.active = index;
    if (index >= 0) {
      this.rows[index].classList.add("tcv_context_menu_active");
    }
  }

  /** Run an enabled entry's action; the menu closes first, as after any choice. */
  private choose(index: number): void {
    const entry = this.entries[index];
    if (entry === undefined || !entry.enabled) return;
    this.close();
    entry.action();
  }

  /** A press anywhere but on the menu closes it, and does what it does anyway. */
  private onPointerDown = (e: PointerEvent): void => {
    if (this.menu !== null && e.target instanceof Node) {
      if (this.menu.contains(e.target)) return;
    }
    this.close();
  };

  /** No browser menu over the menu itself. */
  private onContextMenu = (e: MouseEvent): void => {
    if (this.menu !== null && e.target instanceof Node) {
      if (this.menu.contains(e.target)) e.preventDefault();
    }
  };

  /**
   * Escape closes, the arrow keys move between the enabled entries and Enter or
   * Space chooses one; the menu keeps these keys from the viewer's shortcuts.
   * Any other key (not a bare modifier) closes the menu and goes on as usual.
   */
  private onKeyDown = (e: KeyboardEvent): void => {
    const consume = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    switch (e.key) {
      case "Escape":
        consume();
        this.close();
        return;
      case "ArrowDown":
      case "ArrowUp": {
        consume();
        const step = e.key === "ArrowDown" ? 1 : -1;
        const count = this.entries.length;
        let index = this.active;
        for (let i = 0; i < count; i++) {
          index = (index + step + count) % count;
          if (this.entries[index].enabled) {
            this.setActive(index);
            return;
          }
        }
        return;
      }
      case "Enter":
      case " ":
        consume();
        if (this.active >= 0) this.choose(this.active);
        return;
      case "Shift":
      case "Control":
      case "Alt":
      case "Meta":
        return;
      default:
        this.close();
    }
  };
}
