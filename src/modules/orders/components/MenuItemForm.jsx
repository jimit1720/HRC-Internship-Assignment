import { useEffect, useRef, useState } from 'react'
import {
  DIETARY_OPTIONS,
  isSharedMenuItem,
  SPICE_LEVEL_OPTIONS,
  validateMenuItemInput,
} from '../../../services/ordersService'
import { formatFormValidationSummary } from './filterControls'

function buildInitialMemberships(menuDefinitions, initialItem, defaultMenuId) {
  const result = {}
  const existingMemberships =
    initialItem &&
    initialItem.menuMemberships &&
    typeof initialItem.menuMemberships === 'object'
      ? initialItem.menuMemberships
      : null

  for (const menuDef of menuDefinitions) {
    const firstCat = menuDef.categories[0] || null
    const firstSub = firstCat?.subcategories?.[0] || null
    const placement = existingMemberships ? existingMemberships[menuDef.id] : null

    if (placement && typeof placement === 'object') {
      const matchedCat = menuDef.categories.find((c) => c.id === placement.categoryId) || null
      const matchedSub =
        matchedCat && placement.subcategoryId
          ? matchedCat.subcategories.find((s) => s.id === placement.subcategoryId) || null
          : null

      result[menuDef.id] = {
        enabled: true,
        categoryId: matchedCat ? matchedCat.id : '',
        subcategoryId: matchedSub
          ? matchedSub.id
          : matchedCat
            ? matchedCat.subcategories[0]?.id || ''
            : '',
      }
    } else {
      result[menuDef.id] = {
        enabled: !initialItem && menuDef.id === defaultMenuId,
        categoryId: firstCat ? firstCat.id : '',
        subcategoryId: firstSub ? firstSub.id : '',
      }
    }
  }

  return result
}

function buildInitialFormState(menuDefinitions, initialItem, defaultMenuId) {
  if (!initialItem) {
    return {
      name: '',
      price: '',
      dietary: 'veg',
      available: true,
      sku: '',
      portion: '',
      kitchenStation: '',
      prepTimeMins: '',
      spiceLevel: '',
      description: '',
      memberships: buildInitialMemberships(menuDefinitions, null, defaultMenuId),
    }
  }

  const validDietary = ['veg', 'vegan', 'non-veg'].includes(initialItem.dietary)
    ? initialItem.dietary
    : ''

  return {
    name: initialItem.name || '',
    price:
      initialItem.price !== undefined && initialItem.price !== null
        ? String(initialItem.price)
        : '',
    dietary: validDietary,
    available: Boolean(initialItem.available),
    sku: initialItem.sku || '',
    portion: initialItem.portion || '',
    kitchenStation: initialItem.kitchenStation || '',
    prepTimeMins:
      typeof initialItem.prepTimeMins === 'number' && Number.isFinite(initialItem.prepTimeMins)
        ? String(initialItem.prepTimeMins)
        : '',
    spiceLevel: initialItem.spiceLevel || '',
    description: initialItem.description || '',
    memberships: buildInitialMemberships(menuDefinitions, initialItem, defaultMenuId),
  }
}

/**
 * Accessible, responsive Add / Edit menu item form with INR price validation,
 * dietary validation, and cascading menu -> category -> subcategory taxonomy selectors.
 *
 * @param {Object} props
 * @param {'create' | 'edit'} props.mode
 * @param {Object | null} [props.initialItem]
 * @param {string} props.defaultMenuId
 * @param {Array<Object>} props.menuDefinitions
 * @param {(payload: Object) => { ok: boolean, error?: string, fieldErrors?: Record<string, string> }} props.onSubmit
 * @param {() => void} props.onCancel
 */
function MenuItemForm({
  mode,
  initialItem = null,
  defaultMenuId,
  menuDefinitions,
  onSubmit,
  onCancel,
}) {
  const [formState, setFormState] = useState(() =>
    buildInitialFormState(menuDefinitions, initialItem, defaultMenuId),
  )
  const [fieldErrors, setFieldErrors] = useState({})
  const [submitError, setSubmitError] = useState('')
  const nameInputRef = useRef(null)

  useEffect(() => {
    nameInputRef.current?.focus()
  }, [])

  const isEditMode = mode === 'edit' && Boolean(initialItem)
  const enabledMenuIds = menuDefinitions
    .filter((menu) => formState.memberships[menu.id]?.enabled)
    .map((menu) => menu.id)
  const isSharedSelection = enabledMenuIds.length > 1
  const wasOriginallyShared = isEditMode && isSharedMenuItem(initialItem)

  function clearFieldError(...keys) {
    let changed = false
    const next = { ...fieldErrors }
    for (const key of keys) {
      if (key in next) {
        delete next[key]
        changed = true
      }
    }
    if (changed) {
      setFieldErrors(next)
    }
    if (submitError) {
      const targetErrors = changed ? next : fieldErrors
      const remainingCount = Object.keys(targetErrors).length
      setSubmitError(remainingCount > 0 ? formatFormValidationSummary(targetErrors) : '')
    }
  }

  function handleFieldChange(field, value) {
    setFormState((prev) => ({
      ...prev,
      [field]: value,
    }))
    clearFieldError(field)
  }

  function handleToggleMenuMembership(menuDef) {
    setFormState((prev) => {
      const current = prev.memberships[menuDef.id] || {
        enabled: false,
        categoryId: '',
        subcategoryId: '',
      }
      const nextEnabled = !current.enabled
      const fallbackCat = menuDef.categories[0] || null
      const categoryId = current.categoryId || (fallbackCat ? fallbackCat.id : '')
      const catDef = menuDef.categories.find((c) => c.id === categoryId) || fallbackCat
      const subcategoryId =
        current.subcategoryId &&
        catDef?.subcategories?.some((s) => s.id === current.subcategoryId)
          ? current.subcategoryId
          : catDef?.subcategories?.[0]?.id || ''

      return {
        ...prev,
        memberships: {
          ...prev.memberships,
          [menuDef.id]: {
            enabled: nextEnabled,
            categoryId: catDef ? catDef.id : '',
            subcategoryId,
          },
        },
      }
    })
    clearFieldError('menuMemberships', `${menuDef.id}Category`, `${menuDef.id}Subcategory`)
  }

  function handleCategoryChange(menuDef, nextCategoryId) {
    const catDef = menuDef.categories.find((c) => c.id === nextCategoryId) || null
    const nextSubId = catDef?.subcategories?.[0]?.id || ''

    setFormState((prev) => ({
      ...prev,
      memberships: {
        ...prev.memberships,
        [menuDef.id]: {
          ...prev.memberships[menuDef.id],
          enabled: true,
          categoryId: nextCategoryId,
          subcategoryId: nextSubId,
        },
      },
    }))
    clearFieldError('menuMemberships', `${menuDef.id}Category`, `${menuDef.id}Subcategory`)
  }

  function handleSubcategoryChange(menuDef, nextSubcategoryId) {
    setFormState((prev) => ({
      ...prev,
      memberships: {
        ...prev.memberships,
        [menuDef.id]: {
          ...prev.memberships[menuDef.id],
          enabled: true,
          subcategoryId: nextSubcategoryId,
        },
      },
    }))
    clearFieldError('menuMemberships', `${menuDef.id}Subcategory`)
  }

  function buildPayload() {
    const menuMemberships = {}
    for (const menuDef of menuDefinitions) {
      const entry = formState.memberships[menuDef.id]
      if (entry?.enabled) {
        menuMemberships[menuDef.id] = entry.subcategoryId
          ? {
              categoryId: entry.categoryId,
              subcategoryId: entry.subcategoryId,
            }
          : {
              categoryId: entry.categoryId,
            }
      }
    }

    return {
      name: formState.name,
      price: formState.price,
      dietary: formState.dietary,
      available: formState.available,
      sku: formState.sku,
      portion: formState.portion,
      kitchenStation: formState.kitchenStation,
      prepTimeMins: formState.prepTimeMins,
      spiceLevel: formState.spiceLevel,
      description: formState.description,
      menuMemberships,
    }
  }

  function focusFirstInvalidField(errors) {
    if (typeof document === 'undefined' || !errors || typeof errors !== 'object') {
      return
    }
    const orderedKeys = ['name', 'price', 'dietary', 'menuMemberships']
    for (const menuDef of menuDefinitions) {
      orderedKeys.push(`${menuDef.id}Category`, `${menuDef.id}Subcategory`)
    }
    orderedKeys.push('prepTimeMins')

    const firstKey = orderedKeys.find((key) => Boolean(errors[key])) || Object.keys(errors)[0]
    if (!firstKey) {
      return
    }

    let targetId = ''
    if (firstKey === 'name') {
      targetId = 'orders-form-name'
    } else if (firstKey === 'price') {
      targetId = 'orders-form-price'
    } else if (firstKey === 'prepTimeMins') {
      targetId = 'orders-form-prep'
    } else if (firstKey === 'dietary') {
      targetId = `orders-form-dietary-${DIETARY_OPTIONS[0]?.id || 'veg'}`
    } else if (firstKey === 'menuMemberships') {
      targetId = menuDefinitions[0] ? `orders-form-${menuDefinitions[0].id}-included` : ''
    } else if (firstKey.endsWith('Category')) {
      const menuId = firstKey.slice(0, -'Category'.length)
      targetId = `orders-form-${menuId}-category`
    } else if (firstKey.endsWith('Subcategory')) {
      const menuId = firstKey.slice(0, -'Subcategory'.length)
      targetId = `orders-form-${menuId}-subcategory`
    }

    if (targetId) {
      document.getElementById(targetId)?.focus()
    }
  }

  function handleSubmit(event) {
    event.preventDefault()
    const payload = buildPayload()
    const validation = validateMenuItemInput(payload)

    if (!validation.valid) {
      setFieldErrors(validation.errors)
      setSubmitError(formatFormValidationSummary(validation.errors, validation.error))
      focusFirstInvalidField(validation.errors)
      return
    }

    const result = onSubmit(payload)
    if (result && !result.ok) {
      const nextErrors = result.fieldErrors || {}
      setFieldErrors(nextErrors)
      setSubmitError(
        formatFormValidationSummary(
          nextErrors,
          result.error || 'Unable to save menu item.',
        ),
      )
      focusFirstInvalidField(nextErrors)
    }
  }

  return (
    <section
      className="orders-editor-card"
      aria-labelledby="orders-editor-heading"
    >
      <div className="orders-editor-card__header">
        <div>
          <span className="orders-editor-card__eyebrow">
            {isEditMode ? `Editing Record, ${initialItem.id}` : 'New Catalog Record'}
          </span>
          <h2 id="orders-editor-heading" className="orders-editor-card__title">
            {isEditMode ? `Edit "${initialItem.name}"` : 'Add Menu Item'}
          </h2>
        </div>

        <button
          type="button"
          className="orders-btn orders-btn--ghost"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>

      {(isSharedSelection || wasOriginallyShared) && (
        <div className="orders-manage-notice" role="note">
          <strong>Shared Catalog Item:</strong>{' '}
          {isSharedSelection
            ? 'This dish is assigned to both the Restaurant and Café menus as a single central record. Edits to name, price, dietary status, availability, and kitchen details update both menus together.'
            : 'This item was previously shared across both menus. Saving with only one menu checked will remove it from the unchecked menu while keeping the single record intact.'}
        </div>
      )}

      {submitError && (
        <div className="orders-manage-alert orders-manage-alert--error" role="alert">
          {submitError}
        </div>
      )}

      <form className="orders-form" onSubmit={handleSubmit} noValidate>
        <div className="orders-form__grid">
          <div className="orders-form__field orders-form__field--wide">
            <label htmlFor="orders-form-name" className="orders-form__label">
              Dish / Beverage Name <span className="orders-form__req">*</span>
            </label>
            <input
              ref={nameInputRef}
              id="orders-form-name"
              type="text"
              className={`orders-form__input${
                fieldErrors.name ? ' orders-form__input--invalid' : ''
              }`}
              value={formState.name}
              onChange={(event) => handleFieldChange('name', event.target.value)}
              placeholder="e.g. Smoked Dal Makhani, Cold Brew Tonic"
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? 'orders-form-name-error' : undefined}
              required
            />
            {fieldErrors.name && (
              <p id="orders-form-name-error" className="orders-form__error">
                {fieldErrors.name}
              </p>
            )}
          </div>

          <div className="orders-form__field">
            <label htmlFor="orders-form-price" className="orders-form__label">
              Price (INR ₹) <span className="orders-form__req">*</span>
            </label>
            <input
              id="orders-form-price"
              type="text"
              inputMode="decimal"
              className={`orders-form__input${
                fieldErrors.price ? ' orders-form__input--invalid' : ''
              }`}
              value={formState.price}
              onChange={(event) => handleFieldChange('price', event.target.value)}
              placeholder="e.g. 345"
              aria-invalid={Boolean(fieldErrors.price)}
              aria-describedby={fieldErrors.price ? 'orders-form-price-error' : undefined}
              required
            />
            {fieldErrors.price && (
              <p id="orders-form-price-error" className="orders-form__error">
                {fieldErrors.price}
              </p>
            )}
          </div>

        </div>

        <div className="orders-form__split">
          <fieldset
            className={`orders-form__fieldset${
              fieldErrors.dietary ? ' orders-form__fieldset--invalid' : ''
            }`}
            aria-describedby={fieldErrors.dietary ? 'orders-form-dietary-error' : undefined}
          >
            <legend className="orders-form__label">
              Dietary Classification <span className="orders-form__req">*</span>
            </legend>
            <div className="orders-form__radio-row">
              {DIETARY_OPTIONS.map((option) => {
                const isChecked = formState.dietary === option.id
                return (
                  <label
                    key={option.id}
                    className={`orders-form__choice${
                      isChecked ? ' orders-form__choice--active' : ''
                    }`}
                  >
                    <input
                      id={`orders-form-dietary-${option.id}`}
                      type="radio"
                      name="orders-form-dietary"
                      value={option.id}
                      checked={isChecked}
                      aria-invalid={Boolean(fieldErrors.dietary)}
                      onChange={() => handleFieldChange('dietary', option.id)}
                    />
                    <span>{option.label}</span>
                  </label>
                )
              })}
            </div>
            {fieldErrors.dietary && (
              <p id="orders-form-dietary-error" className="orders-form__error">
                {fieldErrors.dietary}
              </p>
            )}
          </fieldset>

          <fieldset className="orders-form__fieldset">
            <legend className="orders-form__label">Service Availability</legend>
            <label className="orders-form__switch-label">
              <input
                type="checkbox"
                checked={formState.available}
                onChange={(event) => handleFieldChange('available', event.target.checked)}
              />
              <span>
                {formState.available
                  ? 'Available for service'
                  : 'Unavailable (off menu)'}
              </span>
            </label>
          </fieldset>
        </div>

        <fieldset
          className={`orders-form__fieldset orders-form__fieldset--boxed${
            fieldErrors.menuMemberships ? ' orders-form__fieldset--invalid' : ''
          }`}
          aria-describedby={
            fieldErrors.menuMemberships ? 'orders-form-menus-error' : undefined
          }
        >
          <legend className="orders-form__label">
            Menu Membership &amp; Taxonomy <span className="orders-form__req">*</span>
          </legend>

          {fieldErrors.menuMemberships && (
            <p id="orders-form-menus-error" className="orders-form__error">
              {fieldErrors.menuMemberships}
            </p>
          )}

          <div className="orders-form__menus-grid">
            {menuDefinitions.map((menuDef) => {
              const placement = formState.memberships[menuDef.id] || {
                enabled: false,
                categoryId: '',
                subcategoryId: '',
              }
              const selectedCategory =
                menuDef.categories.find((cat) => cat.id === placement.categoryId) || null
              const subcategoryList = selectedCategory?.subcategories || []
              const catErr = fieldErrors[`${menuDef.id}Category`]
              const subErr = fieldErrors[`${menuDef.id}Subcategory`]

              return (
                <div
                  key={menuDef.id}
                  className={`orders-form__menu-box${
                    placement.enabled ? ' orders-form__menu-box--enabled' : ''
                  }`}
                >
                  <label
                    htmlFor={`orders-form-${menuDef.id}-included`}
                    className="orders-form__menu-toggle"
                  >
                    <input
                      id={`orders-form-${menuDef.id}-included`}
                      type="checkbox"
                      checked={placement.enabled}
                      aria-invalid={Boolean(fieldErrors.menuMemberships)}
                      aria-describedby={
                        fieldErrors.menuMemberships ? 'orders-form-menus-error' : undefined
                      }
                      onChange={() => handleToggleMenuMembership(menuDef)}
                    />
                    <span>Include in {menuDef.label || menuDef.name}</span>
                  </label>

                  {placement.enabled && (
                    <div className="orders-form__taxonomy-fields">
                      <div className="orders-form__field">
                        <label
                          htmlFor={`orders-form-${menuDef.id}-category`}
                          className="orders-form__label"
                        >
                          {menuDef.name} Category <span className="orders-form__req">*</span>
                        </label>
                        <select
                          id={`orders-form-${menuDef.id}-category`}
                          className={`orders-form__select${
                            catErr ? ' orders-form__input--invalid' : ''
                          }`}
                          value={placement.categoryId}
                          onChange={(event) =>
                            handleCategoryChange(menuDef, event.target.value)
                          }
                          aria-invalid={Boolean(catErr)}
                          aria-describedby={
                            catErr ? `orders-form-${menuDef.id}-category-error` : undefined
                          }
                        >
                          <option value="">Select category…</option>
                          {menuDef.categories.map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {cat.name}
                            </option>
                          ))}
                        </select>
                        {catErr && (
                          <p
                            id={`orders-form-${menuDef.id}-category-error`}
                            className="orders-form__error"
                          >
                            {catErr}
                          </p>
                        )}
                      </div>

                      <div className="orders-form__field">
                        <label
                          htmlFor={`orders-form-${menuDef.id}-subcategory`}
                          className="orders-form__label"
                        >
                          {menuDef.name} Subcategory <span className="orders-form__req">*</span>
                        </label>
                        <select
                          id={`orders-form-${menuDef.id}-subcategory`}
                          className={`orders-form__select${
                            subErr ? ' orders-form__input--invalid' : ''
                          }`}
                          value={placement.subcategoryId}
                          disabled={!selectedCategory || subcategoryList.length === 0}
                          onChange={(event) =>
                            handleSubcategoryChange(menuDef, event.target.value)
                          }
                          aria-invalid={Boolean(subErr)}
                          aria-describedby={
                            subErr ? `orders-form-${menuDef.id}-subcategory-error` : undefined
                          }
                        >
                          <option value="">Select subcategory…</option>
                          {subcategoryList.map((sub) => (
                            <option key={sub.id} value={sub.id}>
                              {sub.name}
                            </option>
                          ))}
                        </select>
                        {subErr && (
                          <p
                            id={`orders-form-${menuDef.id}-subcategory-error`}
                            className="orders-form__error"
                          >
                            {subErr}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </fieldset>

        <div className="orders-form__grid orders-form__grid--details">
          <div className="orders-form__field">
            <label htmlFor="orders-form-portion" className="orders-form__label">
              Portion <span className="orders-form__opt">(Optional)</span>
            </label>
            <input
              id="orders-form-portion"
              type="text"
              className="orders-form__input"
              value={formState.portion}
              onChange={(event) => handleFieldChange('portion', event.target.value)}
              placeholder="e.g. 240 g, 6 pcs, 300 ml"
            />
          </div>

          <div className="orders-form__field">
            <label htmlFor="orders-form-station" className="orders-form__label">
              Kitchen Station <span className="orders-form__opt">(Optional)</span>
            </label>
            <input
              id="orders-form-station"
              type="text"
              className="orders-form__input"
              value={formState.kitchenStation}
              onChange={(event) => handleFieldChange('kitchenStation', event.target.value)}
              placeholder="e.g. Tandoor, Espresso Bar"
            />
          </div>

          <div className="orders-form__field">
            <label htmlFor="orders-form-prep" className="orders-form__label">
              Prep Time (mins) <span className="orders-form__opt">(Optional)</span>
            </label>
            <input
              id="orders-form-prep"
              type="text"
              inputMode="decimal"
              className={`orders-form__input${
                fieldErrors.prepTimeMins ? ' orders-form__input--invalid' : ''
              }`}
              value={formState.prepTimeMins}
              onChange={(event) => handleFieldChange('prepTimeMins', event.target.value)}
              placeholder="e.g. 15"
              aria-invalid={Boolean(fieldErrors.prepTimeMins)}
              aria-describedby={
                fieldErrors.prepTimeMins ? 'orders-form-prep-error' : undefined
              }
            />
            {fieldErrors.prepTimeMins && (
              <p id="orders-form-prep-error" className="orders-form__error">
                {fieldErrors.prepTimeMins}
              </p>
            )}
          </div>

          <div className="orders-form__field">
            <label htmlFor="orders-form-spice" className="orders-form__label">
              Spice Level <span className="orders-form__opt">(Optional)</span>
            </label>
            <select
              id="orders-form-spice"
              className="orders-form__select"
              value={formState.spiceLevel}
              onChange={(event) => handleFieldChange('spiceLevel', event.target.value)}
            >
              {SPICE_LEVEL_OPTIONS.map((level) => (
                <option key={level || 'none'} value={level}>
                  {level || 'Not specified'}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="orders-form__field">
          <label htmlFor="orders-form-description" className="orders-form__label">
            Description <span className="orders-form__opt">(Optional)</span>
          </label>
          <textarea
            id="orders-form-description"
            rows="3"
            className="orders-form__textarea"
            value={formState.description}
            onChange={(event) => handleFieldChange('description', event.target.value)}
            placeholder="Brief tasting notes, ingredients, or preparation details..."
          />
        </div>

        <div className="orders-form__actions">
          <button type="button" className="orders-btn orders-btn--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="orders-btn orders-btn--primary">
            {isEditMode ? 'Save Changes' : 'Create Menu Item'}
          </button>
        </div>
      </form>
    </section>
  )
}

export default MenuItemForm
