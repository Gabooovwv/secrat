function select(button) {
  const group = button.closest(".switch")
  for (const item of group.querySelectorAll("button")) {
    const panel = document.getElementById(item.getAttribute("aria-controls"))
    item.setAttribute("aria-pressed", String(item === button))
    panel.hidden = item !== button
    if (item === button && panel.querySelector("pre")) {
      group.nextElementSibling.dataset.copy = panel.querySelector("code").id
    }
  }
}

for (const button of document.querySelectorAll(".switch button")) {
  button.onclick = () => select(button)
}

function openSection() {
  const button = [...document.querySelectorAll(".switch button")].find(item =>
    item.getAttribute("aria-controls") === location.hash.slice(1))
  if (!button) return
  select(button)
  button.closest("section").scrollIntoView()
}
window.addEventListener("hashchange", openSection)
openSection()

for (const button of document.querySelectorAll("[data-copy]")) {
  const icon = button.querySelector("use")
  let timer
  button.onclick = async () => {
    const source = document.getElementById(button.dataset.copy)
    const status = document.getElementById("copy-status")
    clearTimeout(timer)
    try {
      await navigator.clipboard.writeText(source.textContent)
      status.textContent = "Copied to clipboard."
      icon.setAttribute("href", "#check")
    } catch {
      const selection = window.getSelection()
      selection.selectAllChildren(source)
      status.textContent = "Text selected. Copy it with your keyboard."
      button.title = "Copy the selected text manually"
    }
    timer = setTimeout(() => {
      icon.setAttribute("href", "#copy")
      button.title = button.getAttribute("aria-label")
      status.textContent = ""
    }, 1800)
  }
}
