type Hint = [english: string, russian: string, shortcut?: string];
const undo = /Mac/.test(navigator.platform) ? "Cmd" : "Ctrl";
const hints: Record<string, Hint> = {
  "New project": ["Start a fresh project.", "Начать новый проект."],
  Open: [
    "Load a local RON or JSON project.",
    "Открыть проект RON или JSON с диска.",
  ],
  "Save RON": [
    "Download the project as a RON file.",
    "Скачать проект в формате RON.",
  ],
  "Save JSON": [
    "Download the project as a JSON file.",
    "Скачать проект в формате JSON.",
  ],
  "Export Video": [
    "Save a clip or the full reel as MP4, WebM or GIF.",
    "Сохранить клип или все клипы одним роликом в MP4, WebM или GIF.",
  ],
  Help: [
    "Search the guide or browse by task.",
    "Найти ответ в руководстве или выбрать тему.",
    "F1",
  ],
  "Close Help": ["Return to the editor.", "Вернуться в редактор.", "Esc"],
  "Clear Help search": [
    "Show all chapters again.",
    "Снова показать все главы.",
  ],
  Setup: [
    "Build the rig and arrange slots and skins.",
    "Настроить rig, slots и skins.",
  ],
  Animate: [
    "Edit transforms and keys at the playhead.",
    "Изменять transforms и keys в позиции playhead.",
  ],
  Graph: [
    "Inspect curves and edit interpolation between keys.",
    "Посмотреть curves и настроить interpolation между keys.",
  ],
  Preview: [
    "Watch the animation without editing overlays.",
    "Посмотреть animation без вспомогательных элементов.",
  ],
  Mixer: ["Preview clip blending instead of angle offsets.", "Посмотреть смешивание клипов без угловых смещений."],
  Angle: ["Preview joint rotation offsets on this clip without editing keys.", "Посмотреть угловые смещения суставов в этом клипе без изменения ключей."],
  Mirror: ["Face the other way without reversing the angle.", "Отразить персонажа, сохранив знак угла."],
  Joints: ["Show or hide joint markers in the preview.", "Показать или скрыть суставы при просмотре."],
  "Reset angle": ["Return to 0° without changing the preset.", "Вернуть угол к 0° без изменения настроек."],
  "Add angle joint": ["Apply the angle to this joint. Negative weights reverse rotation.", "Применить угол к суставу. Отрицательный вес меняет направление вращения."],
  "Remove angle joint": ["Stop applying the offset to this joint.", "Убрать смещение этого сустава."],
  "Import angle preset": ["Replace this clip’s offsets from a separate JSON file.", "Заменить смещения клипа настройками из отдельного файла JSON."],
  "Export angle preset": ["Save joint weights and limits, not the current preview angle.", "Сохранить веса и пределы суставов без текущего угла просмотра."],
  "Select joint": [
    "Pick a joint directly on the stage.",
    "Выбрать joint прямо на сцене.",
  ],
  Pan: [
    "Drag the stage to move the view.",
    "Перетащить сцену, чтобы сместить вид.",
    "Alt + drag",
  ],
  Undo: [
    "Revert the last project edit.",
    "Отменить последнее изменение проекта.",
    `${undo} + Z`,
  ],
  Redo: [
    "Restore the last undone edit.",
    "Вернуть отменённое изменение.",
    `${undo} + Shift + Z`,
  ],
  "Layers and masks": [
    "Control layer order, visibility and mask membership.",
    "Настроить порядок и видимость layers и состав masks.",
  ],
  "Show grid": [
    "Show a grid for alignment.",
    "Показать сетку для выравнивания.",
  ],
  "Show skeleton": [
    "Show bones and joints on the stage.",
    "Показать bones и joints на сцене.",
  ],
  "Onion skin": [
    "Compare the current pose with nearby frames.",
    "Сравнить текущую pose с соседними frames.",
  ],
  "Motion trail": [
    "Trace the path of the selected joint.",
    "Показать путь выбранного joint.",
  ],
  "Motion path": [
    "Color the selected joint's full path by measured speed.",
    "Раскрасить полный путь выбранного joint по измеренной скорости.",
  ],
  "Silhouette and balance": [
    "Show the evaluated silhouette outline, center of mass and support points.",
    "Показать контур силуэта, центр масс и точки опоры.",
  ],
  "Zoom out": ["See more of the stage.", "Уменьшить масштаб сцены."],
  "Zoom in": ["Inspect details on the stage.", "Увеличить масштаб сцены."],
  Fit: [
    "Fit the subject in the viewport.",
    "Поместить объект целиком в область просмотра.",
  ],
  "First frame": ["Jump to the start of the clip.", "Перейти в начало clip."],
  "Previous frame": [
    "Step back one frame.",
    "Перейти на один frame назад.",
    "←",
  ],
  Play: [
    "Start playback at the playhead.",
    "Начать playback с позиции playhead.",
    "Space",
  ],
  Pause: [
    "Stop playback at the current frame.",
    "Приостановить playback на текущем frame.",
    "Space",
  ],
  "Next frame": [
    "Step forward one frame.",
    "Перейти на один frame вперёд.",
    "→",
  ],
  "Last frame": ["Jump to the end of the clip.", "Перейти в конец clip."],
  Loop: ["Repeat the clip during playback.", "Повторять clip при просмотре."],
  "New clip": [
    "Start a blank clip in this project.",
    "Создать пустой clip в этом проекте.",
  ],
  "Duplicate clip": [
    "Make an editable copy of this clip.",
    "Создать копию clip для редактирования.",
  ],
  "Clip settings": [
    "Edit the properties of the current clip.",
    "Изменить параметры текущего clip.",
  ],
  "Transfer clip": [
    "Bring a clip in from another project.",
    "Перенести clip из другого проекта.",
  ],
  "Generate clip": [
    "Create a breathing or walk cycle.",
    "Создать breathing или walk cycle.",
  ],
  "Preview motion": [
    "Check the generated motion before creating a clip.",
    "Проверить движение до создания clip.",
  ],
  "Create clip": [
    "Add the configured clip to this project.",
    "Добавить настроенный clip в проект.",
  ],
  "Delete clip": [
    "Remove this clip from the project.",
    "Удалить этот clip из проекта.",
  ],
  "Save changes": [
    "Apply the edited settings.",
    "Применить изменённые параметры.",
  ],
  Analyze: [
    "Inspect speed, acceleration and loop gaps.",
    "Проверить скорость, ускорение и расхождения на стыке loop.",
  ],
  "Run analysis": [
    "Recalculate metrics with the selected settings.",
    "Пересчитать показатели с выбранными параметрами.",
  ],
  Events: [
    "Browse or edit events in this clip.",
    "Просмотреть или изменить events в этом clip.",
  ],
  "Add event": [
    "Place an event at the playhead.",
    "Добавить event в позиции playhead.",
  ],
  "Save event": [
    "Apply the event time, ID and payload.",
    "Сохранить время, ID и payload для event.",
  ],
  "Delete event": [
    "Remove the selected event from the clip.",
    "Удалить выбранный event из clip.",
  ],
  "Pose library": [
    "Capture poses and reuse them across clips.",
    "Сохранять poses и использовать их в других clips.",
  ],
  "Capture pose": [
    "Save local transforms for reuse.",
    "Сохранить local transforms для повторного использования.",
  ],
  "Stamp at playhead": [
    "Write the saved pose as keys at the playhead.",
    "Записать pose как keys в позиции playhead.",
  ],
  "Replace keys": [
    "Overwrite conflicting keys with the saved pose.",
    "Заменить совпадающие keys значениями из pose.",
  ],
  Rename: ["Update the saved pose name.", "Изменить имя сохранённой pose."],
  Delete: [
    "Remove the saved pose, keeping stamped keys.",
    "Удалить pose, сохранив ранее записанные keys.",
  ],
  "Confirm delete": [
    "Delete the pose now. Stamped keys stay in place.",
    "Удалить pose сейчас. Записанные keys останутся.",
  ],
  "New layer": [
    "Set up a separate layer for slots.",
    "Настроить отдельный layer для slots.",
  ],
  "Move back": [
    "Move the layer one step back.",
    "Сместить layer на шаг назад.",
  ],
  "Move forward": [
    "Move the layer one step forward.",
    "Сместить layer на шаг вперёд.",
  ],
  "New mask": [
    "Choose which joints and slots belong to a mask.",
    "Выбрать joints и slots для новой mask.",
  ],
  "Save mask": ["Apply changes to this mask.", "Сохранить изменения mask."],
  Joint: [
    "Edit the selected joint and its parent.",
    "Настроить выбранный joint и его parent.",
  ],
  Slots: [
    "Manage artwork and attachments for the rig.",
    "Настроить изображения и attachments для rig.",
  ],
  Constraints: [
    "Inspect constraints and configure IK.",
    "Проверить constraints и настроить IK.",
  ],
  "Place on stage": [
    "Arm the stage: click to add a child joint under the selected joint.",
    "Включить размещение: щёлкните по сцене, чтобы добавить дочерний joint к выбранному.",
  ],
  "Place joint": [
    "Add the child joint at these world coordinates.",
    "Добавить дочерний joint по этим мировым координатам.",
  ],
  "Apply joint": [
    "Commit the joint settings to the rig.",
    "Сохранить настройки joint в rig.",
  ],
  "Add IK": [
    "Set up a chain and target for IK.",
    "Задать chain и target для IK.",
  ],
  "Edit IK": [
    "Adjust this IK constraint.",
    "Изменить параметры IK constraint.",
  ],
  "Apply IK": [
    "Save the IK constraint settings.",
    "Сохранить настройки IK constraint.",
  ],
  "Add slot": [
    "Set up another slot for artwork.",
    "Настроить ещё один slot для изображения.",
  ],
  "Apply slot": [
    "Save the settings for this slot.",
    "Сохранить настройки slot.",
  ],
  "Add alternate": [
    "Add another attachment for this slot.",
    "Добавить ещё один attachment для slot.",
  ],
  "Duplicate skin": [
    "Create a copy of the selected skin.",
    "Создать копию выбранного skin.",
  ],
  "Choose image": [
    "Bind local PNG or static WebP images (up to 8192 px per side; renderer uploads up to 2048 px); several bind in selection order.",
    "Привязать локальные изображения PNG или статический WebP (до 8192 px по стороне; рендерер загружает до 2048 px); несколько файлов привязываются в порядке выбора.",
  ],
  Cancel: [
    "Discard this draft and go back.",
    "Отменить ввод и вернуться назад.",
  ],
};
const pressed: Record<string, Hint> = {
  "Show grid": ["Hide the alignment grid.", "Скрыть сетку."],
  "Show skeleton": ["Hide the skeleton overlay.", "Скрыть skeleton на сцене."],
  "Onion skin": ["Hide nearby poses.", "Скрыть соседние poses."],
  "Motion trail": ["Hide the joint path.", "Скрыть путь joint."],
  "Motion path": [
    "Hide the speed-colored path and legend.",
    "Скрыть путь со скоростью и legend.",
  ],
  "Silhouette and balance": [
    "Hide the silhouette outline and balance markers.",
    "Скрыть контур силуэта и маркеры баланса.",
  ],
  Loop: [
    "Stop repeating at the end of the clip.",
    "Не повторять clip после окончания.",
  ],
};

// Match user-defined labels by context first: a joint can be named “Play”.
export function describe(b: HTMLButtonElement, title: string) {
  const name =
    b.getAttribute("aria-label") ||
    b.innerText.trim().replace(/\s+/g, " ") ||
    title;
  if (!name) return;
  let hint: Hint | undefined;
  if (b.closest(".row, .trackNames") && !b.matches(".tool"))
    hint = [
      "Select this joint for inspection.",
      "Выбрать этот joint для просмотра.",
    ];
  else if (b.closest(".lmList"))
    hint = ["Inspect and edit this item.", "Открыть параметры элемента."];
  else if (b.closest(".helpGuide nav")) return;
  else if (b.matches(".timelineKey")) {
    const mode = title.split(" · ")[1] || "";
    hint = [
      `${mode} · Drag or use Shift + ←/→ to move. Delete removes the key.`,
      `${mode} · Перетащите или нажмите Shift + ←/→ для перемещения. Delete удаляет key.`,
    ];
  } else if (b.closest(".eventLane"))
    hint = ["Inspect the event at this time.", "Открыть event в этой позиции."];
  else if (b.closest(".motionPanel") && name.includes(" at "))
    hint = [
      "Jump to this joint and time.",
      "Перейти к этому joint и моменту времени.",
    ];
  else if (b.closest(".slotKeyRow") && !name.startsWith("Delete "))
    hint = ["Jump to this slot key.", "Перейти к этому slot key."];
  else if (b.closest(".keyLabel") && !b.hasAttribute("aria-label"))
    hint = [
      "Select this transform channel.",
      "Выбрать этот transform channel.",
    ];
  else if (/^Expand /.test(name))
    hint = ["Show child joints.", "Показать дочерние joints."];
  else if (/^Collapse /.test(name))
    hint = [
      "Hide child joints in the tree.",
      "Скрыть дочерние joints в дереве.",
    ];
  else if (/^(Insert|Add|Update|Replace) .* key$/.test(name))
    hint = [
      "Record this value at the playhead.",
      "Записать значение в позиции playhead.",
    ];
  else if (/^Delete .* key\b/.test(name))
    hint = ["Remove this key from the clip.", "Удалить этот key из clip."];
  else {
    const key =
      b.dataset.hint ??
      (b.matches(".ib-drop") ? "Choose image" : name.split(" · ")[0]);
    if (
      b.getAttribute("aria-pressed") === "true" &&
      Object.hasOwn(pressed, key)
    )
      hint = pressed[key];
    else if (Object.hasOwn(hints, key)) hint = hints[key];
    else if (name.startsWith("Close "))
      hint = ["Return to the editor.", "Вернуться в редактор."];
    else if (/^Delete (IK|layer|mask|joint|slot|skin)$/.test(name))
      hint = [
        "Remove the selected item from this project.",
        "Удалить выбранный элемент из проекта.",
      ];
    else if (/^Create (layer|mask|slot)$/.test(name))
      hint = [
        "Add this item with the current settings.",
        "Добавить элемент с указанными настройками.",
      ];
    else if (/^Rename (layer|skin)$/.test(name))
      hint = ["Apply the new name.", "Сохранить новое имя."];
  }
  if (hint) return { name, hint };
}
